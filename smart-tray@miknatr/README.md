# Smart Tray

Keep frequently used apps on the panel and tuck the rest behind one arrow. Drag icons into your preferred order. Smart Tray remembers their positions when apps restart. Hidden icons stay hidden when their artwork or status changes. You can still click, right-click, double-click and scroll on them if the app supports those actions.

## Set up the panel

Smart Tray requires **Cinnamon 6.6 or later**. Open **Applets**. Remove **System Tray**, **XApp Status Applet** and **Tray Overflow** from the panel if present, then add **Smart Tray**. A second tray can take ownership of some icons. To switch back, remove Smart Tray and restore the two Cinnamon applets, or use Tray Overflow alongside System Tray on X11.

Smart Tray handles XApp status icons and, on X11, legacy XEmbed icons including Wine and Proton clients. The X11 tray is disabled on Wayland. Tests covered Cinnamon 6.6.9 and 6.8.7 on X11 at 1× and 2× and nested Wayland with virtual 1× and 2× displays.

## Organize your icons

- Click the arrow to open the hidden grid. Select **Manage icons** and toggle **Show on panel** for each app. Use **×** under **Not running** to forget its preference and position.
- **Forget inactive apps** skips entries under **Not managed by Smart Tray**. These include icons handled by another tray and saved X11 icons while you’re using Wayland.
- With panel edit mode off, drag one icon onto another using the left button to swap them within the panel or grid. Drop on the arrow to hide an icon. Drag from the grid back onto the tray to pin it. Press **Esc** during a drag to cancel it.
- New apps appear first. Returning apps recover their saved slots even if you moved other icons while they were away. Icons sharing an app identifier share its switch and position.
- Right-click the arrow for **All icons** and **Configure**. Choose the button, hidden count, hover delays, icon size and maximum columns. **Hide new icons by default** affects only apps Smart Tray sees for the first time. Ctrl+right-click a panel icon to reach the applet menu.

For example, start with icons A, B and C in that order. Close B, drag A onto C, then reopen B. The order is now C, B, A.

Short menus fit their contents. Long lists and grids scroll within three quarters of the monitor height. In **Manage icons**, the focused row stays in view. After you forget an app, focus moves to a nearby visibility switch.

Text-only indicators such as **15°C** appear directly in the grid and on vertical panels. For values longer than five characters or spanning multiple lines, hover over the information icon to read the full text.

With the popup open, press **Tab** to focus the first hidden icon. Use **Tab**, **Shift+Tab** or the arrow keys to move. **F6** switches between the popup and the panel. **Enter** (including keypad Enter) or **Space** activates the focused icon like a left-click. **Esc** closes the popup.

## Icon colors

Right-click the arrow and open **Configure → Icon colors**. Keep **Original colors** (the default), use grayscale on the panel only or apply it to the panel and grid. The applet can display any tray icon in grayscale, even if the app provides only a color version. If you rely on color to spot alerts, keep the original colors.

## Identification and privacy

Cinnamon stores app identifiers, visibility and order in applet settings. Smart Tray uses local tray properties, the session bus and limited Linux process information to recognize relayed icons. It checks standard Steam prefix locations for Battle.net when a matching Steam tray icon appears. Optional diagnostics in Looking Glass omit app names and identifiers.

Some apps send a window title as their XApp name. If Smart Tray cannot identify the program, it falls back to simple app identifiers. Names that look like email addresses, filenames or unread counts stay in memory. The icon appears as **Unnamed icon** and visibility changes last only for the session unless a stable identifier becomes available.

Review exported settings before sharing them. A title can resemble an app identifier, and earlier versions may have saved private titles. To remove an old entry, close the app and use **×** under **Manage icons → Not running**.

## Credits

Smart Tray builds on Tray Overflow 2.1, copyright © 2026 electricar, and Linux Mint Cinnamon’s XApp Status Applet and System Tray. Smart Tray combines both tray protocols, adds drag ordering and uses a separate management view. It keeps visibility under your control even when an icon changes.

Distributed under the GNU General Public License, version 2 or later. See LICENSE in the applet directory.
