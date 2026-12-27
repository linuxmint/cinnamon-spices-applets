# System Monitor

A compact Cinnamon panel applet that shows CPU, RAM and disk usage at a glance.

![screenshot](screenshot.png)

## Features

- CPU, RAM and disk usage percentages directly in the panel.
- Symbolic icons in the same XApp style used by `xapp-status`.
- Tooltip and click popup with used/total values.
- Warning color above 75% and critical color above 90%.
- Works on horizontal and vertical panels.

## Settings

- **Update interval**: 1 to 60 seconds (default 2).
- **Icon size**: 8 to 32 pixels (default 16).
- **Disk mount point**: path used for the disk usage (default `/`).

## Installation

### From Cinnamon Spices

Install it from *System Settings → Applets* once it is available in the
[Cinnamon Spices](https://cinnamon-spices.linuxmint.com/applets) store.

### Manual

Copy the `sysmonitor@brunogiubilei` folder into
`~/.local/share/cinnamon/applets/` and restart Cinnamon
(`Alt+F2`, type `r`, press `Enter`).

## Compatibility

- Cinnamon 5.8 or newer.

## Translations

The applet uses gettext. The translation template is
`po/sysmonitor@brunogiubilei.pot`, and Brazilian Portuguese (`pt_BR`) is
included.

To add another language, copy the `.pot` to `<language>.po`, translate it and
compile it with:

```bash
msgfmt -o ~/.local/share/locale/<language>/LC_MESSAGES/sysmonitor@brunogiubilei.mo <language>.po
```

## AI assistance

This applet was developed with the help of **SubQ**, an AI agent running in
**OpenCode** (https://opencode.ai). See [AI_USAGE.md](AI_USAGE.md).

## Author

Bruno Giubilei ([@BrunoGiubilei](https://github.com/BrunoGiubilei))

## License

GPL-3.0
