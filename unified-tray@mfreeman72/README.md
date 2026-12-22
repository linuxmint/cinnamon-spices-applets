# Unified Tray

A Cinnamon applet that replaces both the **XApp Status** applet and the **System Tray** applet with one tray.

It shows all status icons: StatusNotifierItem items, XApp status icons, and old-style (XEmbed) tray icons. Instead of opening the GTK menu that the application draws itself, it shows that menu as a normal Cinnamon panel menu. Menus look and behave like the rest of the panel (with some exceptions*).

## Features

- Shows every tray icon in one applet.
- Shows dbusmenu menus as native Cinnamon panel menus, with icons, check marks (shown as toggle switches), radio buttons and submenus.
- Optionally adds an **Open \<application\>** entry on top of the menu, for icons whose left click opens a window.
- Left click can show the menu, or act like a normal tray icon.
- Drag icons with Ctrl (or Shift) to reorder them.
- **Hidden icons (optional)**: moves icons that you do not use to a menu behind an arrow button. Icons come back temporarily when you use them. You can also pin an icon to the panel, or hide it by hand.

## Requirements

- Cinnamon 6.0 or newer (Linux Mint 21.3 or newer).
- Verified on Linux Mint 27 with Cinnamon 6.8.5.
- `libxapp` (included with Linux Mint Cinnamon 22.3) for XApp status icons.
- `python3` and `gir1.2-atspi-2.0` (included with Linux Mint Cinnamon 22.3) for reading GTK menus.

## Installation

Install it from the Cinnamon Spices website, or from **System Settings → Applets** in Cinnamon.

Remove the stock **XApp Status** and **System Tray** applets from the panel and add **Unified Tray** applet to the panel in their place. Only one Xembed applet can work at a time, so System Tray and Unified Tray will compete for control.

## Settings

General:

- **Left click on an icon**: can show a panel menu (with an *Open* entry), or activates the icon directly like a normal tray.
- **Reorder icons by dragging**: only in panel edit mode with Ctrl or Shift, or at any time with Ctrl.
- **Keep the icon highlighted while its menu is open**: prevents the icon highlighting from turning off when the mouse pointer moves into the menu.
- **Right click opens the application's own menu when it can’t be translated**: Xembed icons’ menus cannot be translated by this applet, so those icons’ own menu can be opened by right-click, if they have one. They will not be themed to the panel.
- **Never show ‘Open’ for these icons (comma separated)**: Menus with their own ‘open’ function that the applet cannot detect can have the applet’s ‘Open \<application\>’ entry removed by entering its name into a comma-separated list.

Hidden icons:

- **Hidden icons (comma separated)**: a comma separated list of applications whose icons should always be hidden. One example is when you have Spotify running within the sound applet’s controls, and the Spotify tray applet is redundant.
- **Move icons that are not used to a hidden icons menu**: icons that are not used are automatically move to the hidden icons menu.
- **Hide icons that have not been used for (hours)**: Set the amount of time, in hours, before an unused icon is automatically hidden.
- **Position of the hidden icons button:** place the hidden icons menu button to the right/bottom or left/top (depending on the orientation of your panel) of the Unified Tray applet.
- **Add a ‘Tray icon’ submenu (hide/pin to the panel) to icon** menus: controls whether icon menus get a **Tray icon** submenu that lets you hide icons in the hidden icons menu or pin them to the panel so that they are not automatically hidden.

## Notes

- The applet keeps its data in `~/.cache/unified-tray` and `~/.local/state/unified-tray@mfreeman72`. No data leaves your computer.
- Icon order, the hidden icons, and what the applet learned about icons are stored there; the *Maintenance* settings button clears them.
- Disclaimer: This was vibe-coded, with some additions from another developer (many thanks to Kevin Langman). It started as a test to see how well AI could do coding something purely from descriptions of what I wanted, with each subsequent iteration coming purely from descriptions of issues or new features that I wanted to see.

## Troubleshooting:

- Not all programs will be themeable to the panel applet. This is a challenge because there are several different types of notification tray icon implementations that need to be accounted for. Some are not possible (mainly the deprecated Xembed tray icons).
- If a modern and up-to-date tray icon uses deprecated Xembed menus, which will show up as standard GTK menus instead of your panel theme, quit the program and restart it. If that fixes the problem and you are running the program from Startup Applications, you may need to add a delay to the program's startup. What is happening is that the program is starting before this applet is ready to receive the tray icon, and it then defaults to the older Xembed menus. Starting the program later gives this applet a chance to initialize before your program runs.

I hope you find this applet useful!
