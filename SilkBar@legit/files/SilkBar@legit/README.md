# SilkBar

A native macOS-style top-left Menu Bar applet for Linux Mint (Cinnamon), featuring a customizable system menu, bold active application menu, and dynamic context-aware dropdowns (`File`, `Edit`, `View`, `Window`) with zero external dependencies.

## Features
* **100% Native Cinnamon Execution:** Uses built-in GJS, `Meta.Window`, `Cinnamon.WindowTracker`, `St.Clipboard`, and `Gio` APIs—no external tools (`xdotool`, etc.) required.
* **System Menu:** Customizable top-left icon (defaults to `linuxmint-logo-badge-symbolic`) with quick access to **About This System** (`neofetch`/`fastfetch`), **System Settings**, **System Monitor**, **Lock Screen**, **Suspend**, **Restart**, and **Shut Down**.
* **Dynamic Bold Active Application Menu:** Automatically tracks the focused window, cleans up application names (stripping `.py` suffixes and document titles), and provides app-specific actions (**New Window**, **Hide**, **Quit**).
* **Context-Aware Menus (`File`, `Edit`, `View`, `Window`):** Dynamically adapts menu items to the active app (File Manager, Browser, Terminal, or general apps) alongside native window tiling (`Tile Left`, `Tile Right`, `Always on Top`, `Scale`, `Expo`) and hover-scrubbing between open menus.
* **Granular Appearance & Spacing Controls:** Toggle individual sections on/off with collapsible sliders for icon size, font sizes, and horizontal element spacing.

## Installation

### Automatic installation (recommended)

Open a terminal and run:

```bash
git clone https://github.com/legitimate-g/SilkBar.git
cd SilkBar
bash install.sh
```

The installer places the applet in:

`~/.local/share/cinnamon/applets/SilkBar@legit/`

Then open **System Settings > Applets**, find **SilkBar**, and add it to a panel. For the intended layout, place it in the far-left panel zone.

### Manual installation

From the cloned or extracted repository directory, run:

```bash
mkdir -p ~/.local/share/cinnamon/applets/SilkBar@legit
cp -a applet.js metadata.json settings-schema.json stylesheet.css icon.png icon.svg \
  ~/.local/share/cinnamon/applets/SilkBar@legit/
```

Then open **System Settings > Applets**, find **SilkBar**, and add it to a panel. If it does not appear, log out and back in.
## Recommended Usage (optional)
1. Set top panel height to ~25
2. Place applet in top left & configure code as you wish!
