# CinnaPad

All your apps in one grid, full screen or in a window. Inspired by the macOS Launchpad, for the Cinnamon desktop.

For Cinnamon 5.8 and newer (Linux Mint 21.2 and newer).

![CinnaPad](screenshot.png)

## Installing

1. Download `CinnaPad-1.3.zip` from the [latest release](https://github.com/m-badawi/CinnaPad/releases/latest).
2. Unpack it into `~/.local/share/cinnamon/applets/`, so that you get the folder `~/.local/share/cinnamon/applets/cinnapad@m-badawi`.
3. Open **System Settings → Applets**, select **CinnaPad** and click **+** to add it to your panel.

Until CinnaPad is available in System Settings itself, updates have to be installed the same way.

## Opening it

Click the icon in the panel or the dock, or press **Super+Z**. Start typing to search, press **Enter** to open the selected app, and press **Esc** or click any empty space, also between the apps, to close.

You can also open it from a corner of the screen, or with a pinch on the touchpad. These are off until you turn them on in the settings. The same corner also closes it again: move the pointer out of it and back in.

![Searching](screenshots/search.png)

Search can also find your open windows by their title or app, and take you to them, also when they're minimized or on another workspace. To use this, turn on **Also find open windows** in the settings, under Grid.

![Open windows in the search results](screenshots/windows.png)

Like the newer macOS, it can also open as a window on your desktop:

![CinnaPad as a window](screenshots/window.png)

## Organizing apps

| To do this | Do that |
|---|---|
| Make a folder | Drag an app onto another one, wait for the highlight, and let go |
| Add to a folder, or take out | Drag the app onto the folder, or out of the open folder |
| Reach another page while dragging | Hold the app at the edge of the screen |
| Rename a folder | Click its title |
| Rename an app | Right-click it and choose Rename, or select it and press **F2** |
| Select several apps | **Ctrl+click** them, then drag or right-click |
| Hide an app | Right-click it and choose Hide |
| Put apps in your own order | Choose Custom order in the settings, then drag them |
| Change the sorting or the view | Click **⋯** in the search bar, or right-click next to the icons |

New names only show in CinnaPad. The apps themselves aren't changed.

![An open folder](screenshots/folder.png)

![The menu in the search bar](screenshots/menu.png)

## Apps that don't show up

CinnaPad shows every app that has a launcher, like Cinnamon's own menu. AppImages and loose programs often have none. There are two ways to add them:

- **App folders:** in the settings, under **Apps**, choose a folder such as `~/Applications`. AppImages in it, and in the folders directly inside it, are added by themselves and made executable. Delete the file and the app goes too. No folder is used until you choose one.
- **Add app…:** in the **⋯** menu. Pick one AppImage, program, script or `.desktop` file from anywhere.

The name and icon are read from the AppImage without running it. This needs `unsquashfs`, which Linux Mint includes. Without it, or for AppImages in a newer format, the file name and a general icon are used, and you can change both with right-click → **Properties**.

These are ordinary launchers in `~/.local/share/applications`, so the apps also show up in Cinnamon's menu, and stay there if you remove CinnaPad.

## Settings

Click **⋯** in the search bar and choose **Settings** (or press **Ctrl+,**), or right-click the panel icon and choose **Configure**.

### Grid

Full screen or window, up to 15 columns and 15 rows, sorting, scrolling sideways in pages or up and down (folders have their own setting), finding open windows, icon size, app names, and wallpaper blur and darkness.

In full screen, the grid covers your panels and dock. **Keep the dock visible** and **Keep the panels visible** each leave theirs in place, and the grid uses the space that's left. The dock is a dock app, such as Plank, if you use one, and otherwise the panel with the window list. If that guess is wrong, choose the panel under **Which one is the dock**. If it's your only panel, it counts as both.

![Grid settings](screenshots/settings-grid.png)

### Opening

The keyboard shortcut, a corner of the screen, a pinch on the touchpad, and what happens when you close it and open it again.

![Opening settings](screenshots/settings-opening.png)

### Panel and dock

Show CinnaPad in the panel, the dock, or both, each with its own icon. Icons you choose yourself stay in the list, so you can switch back to them.

![Panel and dock settings](screenshots/settings-panel-dock.png)

### Apps

Folders with AppImages, single apps, and the apps you have hidden.

![Apps settings](screenshots/settings-apps.png)

### Layout and backup

Sort everything once and keep the result as your own order, start over, or export everything to a file and import it on another computer.

![Layout and backup settings](screenshots/settings-layout.png)

### About

The version, links to the source code and to where you can report problems, the details a bug report needs, and a way to support CinnaPad. It's also in the menu in the search bar.

![About page](screenshots/settings-about.png)

## Good to know

- "Last opened" and "Most used" start counting when you add the applet.
- The touchpad pinch needs Touchégg, which Linux Mint includes, and an X11 session.
- CinnaPad adds itself to the dock when you install it. On a new user account this can take until the next login.
- The dock item is a launcher named CinnaPad in your app menu. Turning the setting off, or removing the applet, removes it again.
- Folders, names and usage counts are kept in `~/.config/cinnapad`. Nothing leaves your computer.

## Licence

GPL-3.0. Credits are in the `CREDITS` file of the applet.

Launchpad and macOS are trademarks of Apple Inc. CinnaPad is an independent project and has no connection to Apple.
