# PocketTray

A system tray with a pocket. Tray icons you rarely need are tucked away in a
small pocket that opens on click or hover; everything else stays visible in
the panel.

![The context menu with one switch per icon, and the panel with the pocket button](screenshot.png)

PocketTray replaces both of Cinnamon's tray applets in one:

- **System Tray** (`systray@cinnamon.org`) – legacy X11 (XEmbed) icons
- **XApp Status Applet** (`xapp-status@cinnamon.org`) – modern status icons,
  including StatusNotifier icons of Electron, Qt and KDE applications, and the
  screen-recording indicator

## Usage

1. Remove *System Tray* and *XApp Status Applet* from your panel.
   If one of them is still there, PocketTray removes itself from the panel
   again and shows a notification, instead of showing icons twice.
2. Add *PocketTray* to the panel.
3. **Right-click PocketTray.** The menu lists every tray icon with its
   application icon, its name and a switch:
   - on – the icon stays in the panel
   - off – the icon goes into the pocket
4. Click (or hover) the pocket button to open the pocket. Clicking an icon
   in the pocket - or its name, if names are shown - works as in the panel.
   The pocket stays open while the application's menu is open. It closes on
   Escape, on a click beside it, and when a window gets the focus, for
   example because the click opened the application's window.

The pocket button only appears when the pocket holds at least one icon.

## Settings

| Setting | Options |
|---|---|
| Open the pocket on | Click, Hover (with delays for opening and closing, shown for Hover only) |
| Keyboard shortcut to open the pocket | Any shortcut; empty by default |
| Pocket layout | Icons only; icons and application name; or icons with status text: one row per icon with the name and the current tooltip, so all states can be read at a glance (legacy X11 icons have no tooltip) |
| Order of the icons in the pocket | Order of appearance, alphabetical, or the order of the hidden-icons list |
| Position of the pocket button | Left or right of the icons (above/below on vertical panels) |
| Icon of the pocket button | Three triangles (default), triangles upside down, four circles, grid, three dots, pocket, drawer, arrows, or a custom icon |
| Put new icons into the pocket | Icons of applications PocketTray has never seen go straight into the pocket; also in the context menu |
| Hidden icons | The list behind the switches in the context menu; can be edited by hand |
| Briefly show changed pocket icons in the panel | Off by default. When a status icon in the pocket changes its picture or label (new message, running backup), it appears in the panel for a configurable time; a click puts it back. The hidden list is not changed. |

## How icons are identified

The hidden-icons list matches names case-insensitively:

| Icon type | Name used | Example |
|---|---|---|
| XApp status icon | its name | `flameshot`, `blueman`, `vorta` |
| StatusNotifier icon without a name | process name | `teams-for-linux` |
| Legacy X11 icon | WM_CLASS | `guake` |

Note: when no status-icon host is running, modern applications fall back to
legacy X11 icons and all show up as `xapp-sn-watcher`. PocketTray is such a
host, so this only happens while it is not on the panel.

## Compatibility

Developed and tested on Linux Mint 22.3 with Cinnamon 6.6.9 on a horizontal
panel. Translations: German.

## Credits and license

Based on `systray@cinnamon.org` and `xapp-status@cinnamon.org` from
[linuxmint/cinnamon](https://github.com/linuxmint/cinnamon), licensed under
GPL-2.0-or-later. PocketTray is distributed under the same license.
