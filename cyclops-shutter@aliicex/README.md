# Cyclops Shutter

A lightweight Linux Mint Cinnamon panel applet to toggle your webcam on or off at the kernel driver level (`uvcvideo`). Defaults to **OFF** at login so you can keep that single eye closed until you actually need it.

## Features
- **One-Click Panel Toggle:** Instantly loads or unloads the `uvcvideo` kernel module from your Cinnamon taskbar.
- **Privacy First:** Automatically disables your webcam upon Cinnamon startup (configurable in applet settings).
- **Active App Protection:** Detects whether an application (such as Zoom, OBS, or a browser) is actively using `/dev/video*` and notifies you which app is holding the camera open rather than failing silently.
- **Global Keyboard Shortcut:** Bind a custom hotkey to open or close the shutter from anywhere.
- **Reversible Passwordless Setup:** Toggle passwordless authentication on or off at any time directly from the applet's right-click menu.
- **External Sync:** Periodically checks `/proc/modules` so the icon stays accurate even if the driver is toggled via terminal.

## Installation

### Manual Install
1. Clone this repository:
   ```bash
   git clone https://github.com/aliicex/cyclops-shutter
   cd cyclops-shutter
   ```
2. Copy the applet to your local Cinnamon applets directory:
   ```bash
   cp -r files/cyclops-shutter@aliicex ~/.local/share/cinnamon/applets/
   ```
3. Open **System Settings → Applets**, find **Cyclops Shutter**, and click **+** to add it to your panel.

## Optional: Passwordless Toggling
By default, Linux requires root privileges to load or unload kernel modules, which triggers a system authentication prompt (`pkexec`) whenever you toggle the webcam.

If you prefer not to enter your password every time, users in the `sudo` group can enable passwordless toggling directly from the panel:
1. Right-click the **Cyclops Shutter** icon on your panel.
2. Select **Enable Passwordless Toggling...** and authenticate once.

### Re-enabling Password Prompts
For stricter privacy—so opening the shutter requires deliberate authentication—you can switch back at any time by right-clicking the panel icon and selecting **Require Password for Toggling...**.

## Licence
GPL-3.0
