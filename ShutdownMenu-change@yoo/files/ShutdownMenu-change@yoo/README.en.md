# Shutdown Menu (change) ShutdownMenu-change

A Cinnamon panel applet: shutdown / log out / screen lock + a custom quick launcher, with grid layout and scene presets.

中文文档：[README.md](README.md)

---

## Contents

- [Introduction](#introduction)
- [Install & Uninstall](#install--uninstall)
- [Usage](#usage)
- [Settings Reference](#settings-reference)
  - [Panel Icon](#panel-icon)
  - [Global Settings](#global-settings)
  - [Built-in Menu Items](#built-in-menu-items)
  - [Custom Menu Items](#custom-menu-items)
  - [Grid Layout](#grid-layout)
  - [Scene Presets](#scene-presets)
  - [Interaction Behavior](#interaction-behavior)
- [Scenes & Unsaved Changes](#scenes--unsaved-changes)
- [Tips](#tips)
- [Limitations](#limitations)
- [Notes](#notes)
- [Development Information](#development-information)

---

## 📖 Introduction

This applet adds an icon to the Cinnamon panel. Clicking it provides quick access to the following system functions:

- **Shut down**: Shows the system confirmation dialog
- **Log out**: Shows the system confirmation dialog
- **Lock screen**: Locks the screen immediately (no confirmation)

In addition, it offers extra handy interactions:

- **Mouse wheel**: Hover and scroll to cycle through workspaces (disabled by default)
- **Middle click**: Show the desktop, open workspace selector (Expo), window selector (Scale), or toggle desktop icons visibility
- **Custom menu items**: Freely add any number of items, from `.desktop` files or custom commands
- **Grid layout**: Display custom items as an icon grid, ideal as a quick launcher
- **Scene presets**: Save the whole configuration as named scenes and switch from the right-click menu or capsule navigation bar

---

## 📦 Install & Uninstall

### Install

1. Copy the whole `ShutdownMenu-change@yoo` folder to `~/.local/share/cinnamon/applets/`:

   Alternatively, use **System Settings → Applets → Install from file** with a packaged zip.

2. Add to panel: right-click an empty spot on the panel → **Applets** → select **ShutdownMenu-change** → add to panel.

3. After installing or updating the JS code, reload Cinnamon: press `Alt+F2`, type `r`, press Enter.

### Uninstall

1. Right-click the panel icon → Remove from panel;
2. Uninstall the applet in **System Settings → Applets**;
3. To clean up completely, delete the scene data directory `~/.local/share/ShutdownMenu-change@yoo/`.

---

## 🖱 Usage

- **Left-click the panel icon**: opens the shutdown menu.
- **Right-click the panel icon**: opens the Scenes submenu for quick scene switching (optionally with a "Default" entry), or click **Configure** to open the settings window.
- **Open settings**: also via **System Settings → Applets**. There are six pages: Settings (panel icon / global / interaction), System (built-in items), Custom (custom items), Grid Layout, Scenes, Help (usage notes).
- **In-menu interaction**: hover over menu items and scroll to switch workspaces (enable "Switch workspace with mouse scroll" in settings first); the feature is auto-disabled while the menu is open to avoid accidental switching.

> 💡 All settings take effect immediately — no Cinnamon restart needed; only installing / updating / editing the code itself requires `Alt+F2` → `r`.

---

## ⚙️ Settings Reference

### Panel Icon

- Freely choose an icon (system icon names or custom image paths supported)
- Adjust icon size (16–64 px; 0 = follow panel size)

### Global Settings

- **Menu item text size**: adjust text size of all menu items (0 = theme default)
- **Menu item icon size**: uniformly adjust icon size (16–48 px)
- **Menu label max chars**: labels longer than this are truncated with an ellipsis

### Built-in Menu Items

- Check the corresponding checkboxes to add items
- **Custom icon**: enter an icon name or pick an image file for each item; a live preview is shown next to the picker
- **Custom command**: replace the default command to change behavior
- Separately toggle a separator below the shutdown item
- **Hide built-in menu items**: hide Quit/Logout/Lock so the menu becomes a pure launcher

### Custom Menu Items

- **Search**: the search box in the toolbar filters the list by name in real time (case-insensitive)
- **Add from `.desktop` / AppImage**: click the **+** button in the list toolbar; the file chooser defaults to "Program files" (`.desktop` and AppImage) with an "All files" option; multi-select adds in batch (duplicates/invalid files skipped with a summary, one permission prompt for all non-executable AppImages); `.desktop` files are auto-parsed, while a single AppImage gets a cleaned-up name, embedded icon extraction via `--appimage-extract` (saved to `~/.local/share/icons`), and a prefilled confirmation dialog; an icon with the same name in the same directory takes priority
- **Import all apps**: click the select-all icon button to import all applications from the start menu at once (duplicates are skipped). Imported items are **unchecked by default** so you can selectively enable the ones you want
- **Add custom command**: click the text icon button to manually enter name, icon and command
- **Checkbox (Show)**: the leftmost checkbox controls whether the item appears in the panel menu. Checked items are automatically pinned to the top
- **Select All / Deselect All / Invert Selection**: buttons below the list toggle all items at once
- **Pin to Top / Refresh List**: move the selected item to the top, or re-sort by checked state (checking no longer auto-sorts; sorting happens on refresh or next open)
- **Delete Unchecked / Clear List**: remove unchecked items or clear the whole list, both with confirmation
- **Edit / Remove / Move up / Move down**: toolbar buttons operate on the selected item
- **Separator**: set an item's **Name to `-`** with an **empty Command**; that row renders as a separator (grid mode ignores separators)
- **Position**: choose whether custom items appear above or below built-in items
- **Separator between groups**: toggle whether a separator is shown between custom and built-in items
- **Overflow scrolling**: enable "Enable scrolling when custom items overflow" to scroll long lists; the scrollbar floats above content without taking space and auto-hides when idle
- **First-run injection**: a "Neofetch" item is added by default as a sample; it can be deleted and won't come back

### Grid Layout

- **Enable grid mode**: display custom items as an icon grid
- **Grid columns**: 2–8
- **Cell width / height**: control each cell's size individually; 0 = auto
- **Show labels**: display names below icons
- **Grid icon size**: independent icon size for grid mode
- **Label spacing**: gap between icon and label

### Scene Presets

- **Default**: a virtual entry not written to disk. Applying it resets everything to the defaults (including the initial Neofetch item)
- **Save as new**: type a name and click "Save as new"; an existing scene with the same name is overwritten
- **Save current scene**: select a saved scene and click 💾 to overwrite it with the current settings
- **Duplicate**: select any scene (including Default) and click 📋 to create a copy
- **Rename**: select a saved scene and click ✏ to change its name
- **Move up / Move down / Delete**: reorder or delete
- **Show default scene in context menu**: when enabled, a "Default" entry appears in the right-click "Scenes" submenu
- **Scene capsule navigation bar**: set "Scene quick-switch capsule" to 1–5 to show a segmented capsule bar at the top of the menu; each segment displays a scene name, the active scene is highlighted; click any segment to switch scenes while the menu stays open

### Interaction Behavior

- **Scroll to switch workspaces**: enable `Switch workspace with mouse scroll` to cycle through workspaces (disabled by default)
- **Middle click action**: choose an action to perform:

| Option | Behavior |
| --- | --- |
| `Nothing` | Does nothing |
| `Show desktop` | Minimizes all windows to show the desktop; trigger again to restore |
| `Show workspace selector (Expo)` | Opens the workspace selector |
| `Show window selector (Scale)` | Opens the window selector |
| `Toggle desktop icons visibility` | Toggles desktop icons on/off |

---

## 💾 Scenes & Unsaved Changes

A scene is a "snapshot" of the whole configuration: panel icon, built-in items, custom items, and grid options. **Scroll/middle-click behavior is global and excluded from scenes.**

There are three switch entry points: the **Apply selected scene** button on the Scenes page, the right-click Scenes submenu, and the capsule navigation bar at the top of the menu.

**Unsaved-changes protection**: before switching, the current settings are compared against the active scene's snapshot. If unsaved changes exist, a confirmation dialog appears with three choices:

- **Save and switch**: overwrite the active scene with the current changes, then switch (shown only when an active scene exists)
- **Discard and switch**: drop the changes and apply the target scene
- **Cancel**: stay as-is

> ℹ️ While on **Default** (no active scene), changes have no scene to be saved into, so the dialog offers only "Discard and switch" and "Cancel". To keep changes, save them as a new scene on the Scenes page first.

---

## 🧩 Tips

- Custom menu items accept **manually entered commands** — a `.desktop` file is not required. For example, a "Reboot" menu item consists of three fields:

```
Name: Reboot
Icon: system-reboot
Command: cinnamon-session-quit --reboot
```
- **Import + checkbox workflow**: import all apps with the select-all button, then batch-toggle checkboxes with the bottom buttons; unchecked items stay out of the menu, checked ones pin to the top.
- **Search filter**: type keywords in the search box to locate an app quickly.
- **Scene-based partitioning**: save a "Work" scene with office apps only, and a "Fun" scene with games and media; switch via the capsule bar.
- Grid mode + "Hide built-in menu items" turns the menu into a Dock-like launcher.
- The icon input accepts two forms: **system icon name** (e.g. `firefox`, `system-shutdown`) or **absolute image path** (e.g. `/usr/share/icons/my-icon.png`).

---

## ⚠️ Limitations

- **Cinnamon desktop only** (Linux Mint 20+ or equivalent; not usable on MATE / Xfce). The settings UI relies on GTK3-based cinnamon-settings.
- **Scroll switching and middle-click actions** are global settings and are not saved/restored with scenes.
- **Default is a virtual scene**: it is never written to disk and cannot be a target of "Save and switch".
- **AppImage icon extraction** relies on the AppImage's built-in `--appimage-extract` and actually executes the AppImage file (for unpacking only). AppImages without this feature cannot have icons extracted automatically — set the icon manually instead.
- **System-wide installs** (e.g. `/usr/share/cinnamon/applets/`, read-only directory) render README files into `~/.cache/ShutdownMenu-change@yoo/`.
- Without `python3-markdown`, the README is rendered by a built-in simple converter supporting: headings, tables, lists, code blocks, bold, inline code, links, blockquotes, horizontal rules.

---

## 📌 Notes

- **Live wallpapers**: when using a live wallpaper (such as Hidamari), toggling "desktop icons visibility" may not work correctly. Enable an option like "Show desktop icons on top of the video" in your live wallpaper tool.
- **Scene file**: all scenes are stored in `~/.local/share/ShutdownMenu-change@yoo/scenes.json` (file mode 0600, readable/writable by the current user only). It contains your custom commands — copy it to back up or migrate scenes.
- **Confirmation dialog**: "Save and switch" overwrites **all** scene-related settings of the active scene — it is not an incremental save.
- **Icon sizes**: a panel icon size of 0 (follow panel) matches system icons best; 16–32 works well for menu icons.
- **Multi-monitor**: the menu reopens automatically after a scene switch; if the menu looks wrong on high-DPI screens, adjust menu text/icon sizes.

---

## 🔧 Development Information

- The code is refactored based on `ShutdownMenuWithIcons@LLOBERA`; the grid-based code refers to `Cinnamenu@json`
- Extended with interaction features, custom menu items, grid layout, and scene presets
- The UI for custom menu items and scenes is provided by standalone Python modules (entry point `widgets.py`, implementation in the `settings_widgets/` package):

| Module | Responsibility |
| --- | --- |
| `custom_app_list.py` (`CustomAppList`) | Parse `.desktop` files and manage the list, with name-based search filtering |
| `scene_manager.py` (`SceneManager`) | Save / apply / duplicate / rename / reorder scenes and unsaved-changes confirmation |
| `icon_picker.py` (`IconPickerRow`) | Icon chooser row with live preview |
| `edit_dialog.py` (`EditDialog`) | Add/edit dialog with live duplicate check |
| `app_data.py` / `ui_helpers.py` | Shared scene defaults, paths, and Gtk helpers |
| `appimage_utils.py` | Pure-function module (no Gtk dependency) for `.desktop` parsing and AppImage icon extraction |
| `readme_button.py` (`ReadmeButton`) | The "Open README" button on the Help page — renders Markdown on the fly and opens it in the default browser |

- License: GPLv3
