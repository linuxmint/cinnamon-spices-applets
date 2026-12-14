# Ümlaut

Panel applet for Ümlaut: system-wide keyboard compose sequences for Linux Mint (Cinnamon, X11).

Hold your trigger key (default: Alt), press a decoration key (e.g. `;`), release, then press a target key (`a` → `ä`). Works in every application. Sequences can also expand text snippets.

## Why Ümlaut

- AltGr and the compose key do not support the pattern *trigger + decoration, then target*, for example `Alt` + `;` and then `e` gives `ë`.
- Frequently used snippets, such as an email address, can be tied to a sequence.
- I did not find a simple solution with a user-friendly configuration UI.

The applet shows the daemon state in the panel (running / stopped / failed), starts, stops and restarts it, and opens the sequence editor.

## Requirements

- Cinnamon 6.0 or newer, **X11 session** (Wayland is not supported)
- `python3-evdev`, `xdotool`, `python3-gi`, `gir1.2-gtk-3.0` (installed by the first-run setup if missing; apt-based distributions)

## First-run setup

After adding the applet, its menu shows **Setup required** and lists what is missing. Click **Set up Ümlaut...**. You are asked for an administrator password once. Setup then:

1. Installs missing packages (`apt`).
2. Writes `/etc/udev/rules.d/71-umlaut-uaccess.rules`, which gives the **logged-in desktop user** access to keyboards and `/dev/uinput` (`uaccess` ACL). No `input` group membership and no logout is needed.
3. Copies default sequence files to `~/.config/umlaut/` (existing files are not overwritten).
4. Installs and starts the user service `~/.config/systemd/user/umlaut.service`, enabled at login.

**What the device access means.** The daemon reads every keystroke to detect sequences and types the result through a virtual keyboard. The access rule grants this to the user's own session, the same exposure as any program running in that session under X11. Other users and inactive sessions get nothing.

Everything runs as your user; only steps 1 and 2 are privileged.

## Remove setup

Use **Remove setup...** in the applet menu. It stops the service, removes the unit and the udev rule (administrator password needed) and clears the device ACLs. Your settings in `~/.config/umlaut/` and the installed packages are kept. Removing the applet from the panel alone does **not** remove the setup.

## Settings and icons

- Sequence files and settings: `~/.config/umlaut/` (edit them with **Configure...**)
- Icon sets: bundled with the applet; add your own in `~/.config/umlaut/icons/` as `name.active.png`, `name.inactive.png`, `name.error.png`, then set `icon_set` in the settings. A change shows up within a few seconds.

## The standalone install

Ümlaut is also available as a standalone version with a tray icon (GitHub). Both cannot run at the same time: they use the same service name. If the standalone version or its tray icon is present, the applet shows **Conflicts with system install**. Uninstall the standalone version first.

## Troubleshooting

- **Failed to start:** the menu shows the last error from the daemon log. Full log: `journalctl --user -u umlaut`.
- **Compose does nothing after setup:** check that the service is running (menu shows **Running**) and that your session is X11.
- **Keyboard plugged in later is not picked up:** the daemon watches for new keyboards; if it does not, use **Restart**.
- **Start limit hit:** after repeated crashes systemd stops restarting the service; fix the cause shown in the menu, then use **Start**.

## Translations

Machine-translated (da, de, es, fr, hu, it, nl, pt_BR). Corrections welcome.
