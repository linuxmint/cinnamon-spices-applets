# Cinnamon Global Menu

Shows the menu bar of the focused window in the Cinnamon panel, the way macOS
does: the application name, then **File**, **Edit**, **View**, ... for whichever
window has focus. The menus open in the panel and run the application's own
actions.

## What it shows

- The focused application's name and, if you want, its icon.
- Its menus and submenus, with icons, ticks and greyed rows, kept up to date
  while the application changes them.
- A system menu at the far left with the session's own entries.
- A small Title menu with About, the preferences and Quit.
- A Show All list of the application's windows.
- The desktop's menus when no window has focus, when the desktop publishes them.

## Requirements

- Cinnamon 6.4, 6.6 or 6.8, on an X11 session. Wayland is not supported: window ids
  and focus tracking come from X11.
- `appmenu-gtk3-module`, so that GTK3 applications publish the menu bar they
  keep inside the window. It is a package in the Linux Mint and Ubuntu
  repositories:

  ```
  sudo apt install appmenu-gtk3-module
  ```

  Applications that publish their menus themselves work without it.

## Install

1. Right-click the panel and choose **Applets**.
2. Open the **Download** tab, find **Cinnamon Global Menu**, and install it.
3. Open the **Manage** tab, select the applet, and click **Add to panel**.
4. Turn on **Panel edit mode** and drag the applet to the left side of the
   panel, next to the window list. Turn off Panel edit mode when you are done.

Restart an application that was already running when `appmenu-gtk3-module` was
installed, so it publishes its menu bar.

## Settings

Right-click the applet and choose **Configure**.

**Application menu**

| Option | Effect |
| --- | --- |
| Show application name | Show the application name before the menus |
| Bold application name | Draw the application name in bold |
| Show application icon | Show the application icon before the name |

**System menu**

| Option | Effect |
| --- | --- |
| Show the system menu | Show the session's own entries at the far left |
| System menu icon | The icon of the system menu button |
| Application icon as the system menu icon | Show the focused application's icon on the system menu button instead of next to its name |
| Icon size | Size of the system menu and application icons, in pixels (0 follows the panel) |
| Software Manager program | A different Software Manager, as a desktop file id or a command |

**Menu clicking**

| Option | Effect |
| --- | --- |
| Menu click mode | **Panel default** uses the panel's own click rule, as the other applets do: a click on another button only closes the open menu. **Mac-like** lets one click move an open menu to another button, and an open menu follows the mouse as it passes over the buttons. |
| Menu hover delay | In Mac-like mode, how long the pointer must rest on another menu title before the open menu switches to it, in milliseconds. 0 switches at once. |

**Menu size**

| Option | Effect |
| --- | --- |
| Compress menu size | Use closer row spacing than the theme's own menus, so long menus and their submenus stay on screen. When off, menus use the theme's normal spacing. |

**Ignored applications**

| Option | Effect |
| --- | --- |
| Applications to leave alone | Programs whose menu should stay in their own window, separated by commas |

## Limitations

Some programs cannot show their menus in the panel, and keep them where they
are:

- Applications that keep their menus in a header bar button, such as many GNOME
  and libadwaita programs. Those menus live inside the application process.
- GTK2 programs.
- Programs with their own toolkit and programs that opt out of global menus.
- Programs run as administrator.

## Log messages

Messages from the applet go to `~/.xsession-errors` or to
`journalctl --user -f`.
