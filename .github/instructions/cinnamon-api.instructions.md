---
applyTo: "**/*.js"
---

# What Cinnamon already provides

A spice's code runs inside the Cinnamon process, so every helper, manager, proxy or wrapper it brings along adds to Cinnamon's startup time and memory. Before writing one, check whether Cinnamon already has it.

Cinnamon's JavaScript is installed on any machine that runs Cinnamon:

- `/usr/share/cinnamon/js/ui` and `/usr/share/cinnamon/js/misc`: the modules listed below.
- `/usr/share/cinnamon/applets` and `/usr/share/cinnamon/desklets`: the stock applets and desklets, which are working examples of all of it.
- Online: https://github.com/linuxmint/cinnamon/tree/master/js

The "Since" column is the first Cinnamon release that has the item. Where it is blank, the item is in every supported version. A file that older versions of Cinnamon also load cannot rely on something newer than those versions, so the last column says what to do there.

## The spice itself

| Need | Use | Since | Before that |
|---|---|---|---|
| Settings | `imports.ui.settings`: `AppletSettings(this, uuid, instanceId)`, `DeskletSettings(this, uuid, instanceId)` or `ExtensionSettings(this, uuid)`, then `bind(key, property, callback)` | | |
| Translations | `const Gettext = imports.gettext;` then `Gettext.bindtextdomain(uuid, GLib.get_home_dir() + "/.local/share/locale")`, which is where Cinnamon installs a spice's translations, and `Gettext.dgettext(uuid, text)` | | |
| Keyboard shortcuts | `Main.keybindingManager.addXletHotKey(this, name, bindings, callback)` and `removeXletHotKey(this, name)` | 6.6 | `Main.keybindingManager.addHotKey(name, bindings, callback)` and `removeHotKey(name)` |
| Tracking signal connections | `imports.misc.signalManager.SignalManager`: `connect(object, signal, callback)`, `disconnectAllSignals()` | | |
| Loading your own modules | `imports.ui.extension.getCurrentExtension().imports` | 6.8 | `require()` |
| Logging | `global.log()`, `global.logWarning()`, `global.logError()` | | |
| Timers | `Util.setTimeout()`, `Util.clearTimeout()`, `Util.setInterval()`, `Util.clearInterval()` from `imports.misc.util`, or `GLib.timeout_add()` | | |
| Limiting how often something runs | `Util.throttle(callback, interval, callFirst)` | | |
| Animation | `actor.ease({ ... })` | 5.4 | |

## Widgets

| Need | Use | Since | Before that |
|---|---|---|---|
| Menus | `imports.ui.popupMenu`: `PopupMenuItem`, `PopupSwitchMenuItem`, `PopupSliderMenuItem`, `PopupSubMenuMenuItem`, `PopupMenuSection`, `PopupMenuManager`. In an applet, `Applet.AppletPopupMenu` | | |
| Tooltips | `imports.ui.tooltips.Tooltip`. In an applet, `this.set_applet_tooltip(text)` | | |
| Dialogs | `imports.ui.modalDialog`: `ModalDialog`, `ConfirmDialog`, `NotifyDialog` | | |
| Sliders | `imports.ui.slider.Slider` | | |
| Notifications | `Main.notify(title, body)`, `Main.warningNotify()`, `Main.criticalNotify()`. For more control, `imports.ui.messageTray`: `Source` and `Notification` | | |
| Choosing a file or folder | `imports.misc.fileDialog`: `open()`, `save()`, `openFolder()` | | |
| Icons | `St.Icon` with `icon_name`. An `icons` folder next to the spice's main file is added to the icon theme automatically. In an applet, `set_applet_icon_name()`, `set_applet_icon_symbolic_name()`, `set_applet_icon_path()` | | |

## The system

| Need | Use | Since | Before that |
|---|---|---|---|
| Running a program | `Util.spawn(argv)`; `Util.spawn_async(argv, callback)` for its output | | |
| Running a program, with output, errors and exit code | `Util.spawnAsyncIO(argv, callback)` | 6.8 | `Gio.Subprocess` |
| Reading a text file | `Cinnamon.get_file_contents_utf8(path, callback)`; the callback receives the contents, or `null` if the file could not be read | | |
| Listing a folder | `imports.misc.fileUtils.listDirAsync(file, callback)` | | |
| The clipboard | `St.Clipboard.get_default()`: `get_text(St.ClipboardType.CLIPBOARD, callback)`, `set_text(St.ClipboardType.CLIPBOARD, text)` | | |
| Loading images | `St.TextureCache.get_default()`: `load_uri_async(uri, width, height)`, `load_icon_name()` | | |
| The icon and label for a file or URI | `Cinnamon.util_get_icon_for_uri(uri)`, `Cinnamon.util_get_label_for_uri(uri)` | | |
| A clock | `new CinnamonDesktop.WallClock()` from `imports.gi.CinnamonDesktop`: its `notify::clock` signal fires when the displayed time changes; `get_clock()`, `get_clock_for_format(format)`, `set_format_string(format)` | | |
| Dates in the user's locale | `Cinnamon.util_format_date(format, date.getTime())`; first day of the week: `Cinnamon.util_get_week_start()` | | |
| Cinnamon's own settings | `global.settings`, the `org.cinnamon` schema | | |
| Screenshots | `new Cinnamon.Screenshot()`: `screenshot()`, `screenshot_area()`, `screenshot_window()`. Their arguments gained `copy_to_clipboard` in 6.8, so check the installed version | | |
| Picking a colour from the screen | `pick_color(x, y, callback)` on a `Cinnamon.Screenshot` | 6.0 | |
| Doing work once Cinnamon is idle | `global.run_at_leisure(callback)` | | |
| Whether the user is idle | `Meta.IdleMonitor.get_core()`: `add_idle_watch(milliseconds, callback)`, `add_user_active_watch(callback)`, `remove_watch(id)`, `get_idletime()` | | |
| Finding a program | `Cinnamon.find_program_in_path(program, callback)` | 6.8 | `GLib.find_program_in_path()` |
| Suspend and resume, lock and unlock, session active | `imports.misc.loginManager.getLoginManager()`: the `prepare-for-sleep`, `lock`, `unlock` and `active-changed` signals, and `inhibit(reason, callback)` | 6.8 | No shared helper |
| Logging out, shutting down, presence, inhibiting | `imports.misc.gnomeSession`: `SessionManager()`, `Presence()`, `Inhibitor()` | | |
| Locking the screen, or whether it is locked | `Main.screensaverController`: `lockScreen()`, `locked`, `active`, the `locked-changed` signal | 6.8 | `imports.misc.screenSaver.ScreenSaverProxy()` |
| Battery and power devices | `imports.misc.powerUtils` for icons, names and levels | 6.8 | `imports.gi.UPowerGlib` |
| Power, brightness and display daemon | `imports.misc.interfaces.getDBusProxyAsync("org.cinnamon.SettingsDaemon.Power", callback)`, also `.Power.Screen`, `.Power.Keyboard` and `org.cinnamon.SettingsDaemon.XRANDR_2` | | |
| Media players | `imports.misc.mprisPlayer.getMprisPlayerManager()`; `imports.misc.albumArt.AlbumArtLoader` for cover art | 6.8 | `imports.misc.interfaces.getDBusProxyWithOwnerAsync("org.mpris.MediaPlayer2.Player", owner, callback)` |
| Applications | `Cinnamon.AppSystem.get_default()`: `lookup_app(id)`, `get_all()`, `get_running()`, `lookup_desktop_wmclass(wmclass)`. The application of a window or process: `Cinnamon.WindowTracker.get_default()`: `get_window_app(window)`, `get_app_from_pid(pid)` | | |
| An application's name, icon and windows; launching it | On the `Cinnamon.App` those return: `get_name()`, `create_icon_texture(size)`, `get_windows()`, `activate()`, `open_new_window(workspace)` | | |
| Launching something on the current workspace | `global.create_app_launch_context()` | | |
| Recent documents | `imports.misc.docInfo.getDocManager()` | | |
| Bookmarks, mounts, volumes and drives | `Main.placesManager` | | |

## Windows, workspaces and monitors

| Need | Use | Since | Before that |
|---|---|---|---|
| Monitors | `Main.layoutManager.monitors`, `primaryMonitor`, `focusMonitor`, `currentMonitor`, `findMonitorForActor(actor)` | | |
| Windows | `global.display`, `global.get_window_actors()`, `Main.getWindowActorsForWorkspace(index)`, `Main.getTabList()`, `Main.isInteresting(window)`, `Main.activateWindow(window)` | | |
| Window previews | `imports.misc.windowUtils`: `createWindowClone()` | | |
| Workspaces | `global.workspace_manager`, `Main.getWorkspaceName(index)`, `Main.moveWindowToNewWorkspace(window)` | | |
| The pointer | `global.get_pointer()`; `imports.misc.pointerTracker.PointerTracker`. Its shape: `global.set_cursor(Cinnamon.Cursor.POINTER)` and `global.unset_cursor()` | | |
| The interface scale factor | `global.ui_scale` | | |
| Putting your own actor on the stage | `Main.layoutManager.addChrome(actor)` and `removeChrome(actor)` | | |

## Instead of running a command-line tool

Do not start a program for something Cinnamon can do in-process. Each one costs a process launch and brittle output parsing. The X11 tools among them talk to Xwayland in a Wayland session: `wmctrl`, `xdotool`, `xprop`, `xwininfo` and `xkill` only see the windows of X11 applications, not native Wayland ones, and `xrandr`, `xset` and `xinput` cannot change the real display or input devices.

| Instead of | Use |
|---|---|
| `wmctrl`, `xdotool`, `xprop`, `xwininfo` | Windows are `Meta.Window` objects. `global.display.focus_window` is the focused one, and each actor from `global.get_window_actors()` gives one with `get_meta_window()`. They have `get_title()`, `get_wm_class()`, `get_frame_rect()`, `get_workspace()`, `get_monitor()`, `activate(time)`, `minimize()`, `maximize(Meta.MaximizeFlags.BOTH)`, `move_to_monitor(index)`, `change_workspace_by_index(index, append)` |
| `xkill` | `window.delete(time)` to close a window, `window.kill()` to force it |
| `xrandr` | `Main.layoutManager.monitors`, `global.display.get_n_monitors()`, `global.display.get_monitor_geometry(index)`. To change the configuration, `CinnamonDesktop.RRScreen` and `RRConfig` |
| `xclip`, `xsel` | `St.Clipboard` |
| `notify-send` | `Main.notify()`, or `imports.ui.messageTray` |
| `xdg-open`, `gio open` | `Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context())` |
| `cinnamon-screensaver-command` | `Main.screensaverController` (6.8) |
| `cinnamon-session-quit`, `systemctl poweroff` | `imports.misc.gnomeSession.SessionManager()`: `LogoutRemote(0)`, `ShutdownRemote()` |
| `dbus-send`, `gdbus`, `qdbus` | A `Gio.DBusProxy` created asynchronously. Check `imports.misc.interfaces` for a ready-made one first |
| `gsettings`, `dconf` | `Gio.Settings`; `global.settings` for the `org.cinnamon` schema |
| `gnome-screenshot` | `Cinnamon.Screenshot` |
| `pactl`, `pacmd`, `amixer` | `imports.gi.Cvc` |
| `playerctl` | `imports.misc.mprisPlayer` (6.8) |
| `nmcli` | `imports.gi.NM`: `NM.Client.new_async()` |
| `upower` | `imports.misc.powerUtils` (6.8), `imports.gi.UPowerGlib` before that |
| `zenity`, `yad` | `imports.ui.modalDialog`, `imports.misc.fileDialog`. For options, the spice's `settings-schema.json` |
| `cat`, `ls`, `date` | `Cinnamon.get_file_contents_utf8()`, `imports.misc.fileUtils.listDirAsync()`, `Cinnamon.util_format_date()` |

## The libraries Cinnamon runs with

A spice can use these directly. Their APIs are not listed here, so look them up before writing your own version of something they do.

| Library | Import | What it has | Source |
|---|---|---|---|
| Muffin, the window manager | `imports.gi.Meta` | Windows, workspaces, monitors, the idle monitor | https://github.com/linuxmint/muffin |
| Clutter and Cogl, which Muffin ships | `imports.gi.Clutter`, `imports.gi.Cogl` | Actors, events, animation and drawing, which St is built on | https://github.com/linuxmint/muffin |
| cinnamon-desktop | `imports.gi.CinnamonDesktop` | `WallClock`, `XkbInfo` for keyboard layouts, `IdleMonitor`, `RRScreen` and `RRConfig` for display configuration, `DesktopThumbnailFactory`, `PnpIds` | https://github.com/linuxmint/cinnamon-desktop |
| cinnamon-desktop's sound library | `imports.gi.Cvc` | `MixerControl` and its streams, sinks and sources, as the stock sound applet uses | https://github.com/linuxmint/cinnamon-desktop |
| XApp | `imports.gi.XApp` | `Favorites`, `GpuOffloadHelper`, `StatusIconMonitor`, `DarkModeManager`. Its Gtk widgets, such as `PreferencesWindow` and `IconChooserDialog`, cannot be used inside Cinnamon, only in a separate Gtk program | https://github.com/linuxmint/xapp |
| cinnamon-menus | `imports.gi.CMenu` | The applications menu tree | https://github.com/linuxmint/cinnamon-menus |

Every class and function of these, with its documentation, is in the introspection files that their development packages install:

- `/usr/share/gir-1.0/XApp-1.0.gir`, `CinnamonDesktop-3.0.gir`, `Cvc-1.0.gir` and `CMenu-3.0.gir`
- `/usr/lib/x86_64-linux-gnu/muffin/Meta-0.gir`, with `Clutter-0.gir` and `Cogl-0.gir` beside it
- `/usr/share/cinnamon/Cinnamon-0.1.gir` and `/usr/share/cinnamon/St-1.0.gir` for Cinnamon's own C API

## Where Cinnamon has no helper

For these, use the platform directly and keep any helper of your own small:

- HTTP requests: `imports.gi.Soup`, asynchronously.
- Writing files, and reading anything that is not text: `Gio.File` with `replace_contents_async()` and `load_contents_async()`.
- Where to keep data: `GLib.get_user_cache_dir()`, `GLib.get_user_state_dir()`, `GLib.get_user_data_dir()`, `GLib.get_user_special_dir()`. Never the spice's own folder.

If something you need is not listed here, search the folders above before concluding it does not exist. This list covers the common cases, not everything.
