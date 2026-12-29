# User Menu Applet

A Cinnamon applet for a customizable user menu.

## Requirements

- Cinnamon **6.6 or later**
- A Linux desktop session running Cinnamon
- `cinnamon-menu-editor`, if you want to use the Menu Editor features

This applet uses Cinnamon’s JavaScript applet APIs and GJS libraries. It is intended for Cinnamon and is not designed for GNOME Shell.

## Installation

### Install for your user

1. Open a terminal in the directory containing the `userMenu@rootloewe` applet folder.
2. Copy the applet folder to Cinnamon’s local applets directory:

   ```bash
   mkdir -p ~/.local/share/cinnamon/applets
   cp -r userMenu@rootloewe ~/.local/share/cinnamon/applets/
   ```

3. Restart Cinnamon or log out and back in.
4. Open System Settings → Applets.
5. Find User Menu and add it to a panel.
6. The installed applet directory should be:

```text
￼~/.local/share/cinnamon/applets/userMenu@rootloewe/
```

## Features

- Show or hide the user’s name and avatar in the panel
- Display icons from the active icon theme in color
- Optionally use a custom icon and label
- Adjust the panel menu icon size
- Adjust application icon sizes in the menu
- Quick actions for system settings, locking the screen, switching users, logging out, and shutting down
- English menu labels, with Cinnamon translations where available

## Settings

| Setting | Description | Default |
|---|---|---:|
| Show user name | Display the user’s name on the panel | On |
| Show user avatar | Display the user’s image on the panel | On |
| Use custom icon | Enable a custom icon and label | Off |
| Custom icon | Choose the symbol to use when a custom icon is enabled | — |
| Custom label | Set the label to display with the custom icon | — |
| Menu icon size | Set the menu icon size in pixels (16–96) | 32 px |
| Menu item icon size | Set application icon sizes in pixels (8–48) | 16 px |

The custom icon and label settings are available when **Use custom icon** is enabled.

## Origin and attribution

This applet is based in part on Cinnamon’s `user@cinnamon.org` applet:

<https://github.com/linuxmint/cinnamon/tree/master/files/usr/share/cinnamon/applets/user%40cinnamon.org>

The original Cinnamon project includes a `COPYING` file containing the GNU General Public License, version 2. This project is distributed under **GPL-2.0**. The full license text is included in the `LICENSE` file.

This is an independent community project and is not affiliated with or endorsed by the Linux Mint or Cinnamon developers.

## Changes

This applet has been modified from the original Cinnamon applet. See the source files and Git history for details of the changes.

## License

Distributed under the GNU General Public License, version 2. See [`LICENSE`](LICENSE) for the complete license text.


