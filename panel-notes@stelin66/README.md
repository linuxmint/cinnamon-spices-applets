# Panel Notes

A compact notes menu for the Cinnamon panel, with a separate native GTK4 editor.
Designed for use under Wayland as well as X11. No Gnote, Tomboy, Xed, or Sticky
installation is required.

## Usage

- Click the panel icon to see recently edited notes and search their titles and text.
- Select a note or choose **New note**. The first line becomes the title automatically.
- Changes are saved 300 ms after typing stops and when the window closes.
- Right-click the panel icon to import existing Gnote notes. The originals are not
  modified and formatting is converted to plain text. Re-imports skip previously
  imported notes.

## Requirements

Python 3, PyGObject, and GTK4 introspection bindings. On Linux Mint and Debian-based
systems, install any missing dependencies using the distribution package manager:

```sh
sudo apt install python3 python3-gi gir1.2-gtk-4.0
```

## Storage

Notes are stored locally as private JSON files under
`$XDG_DATA_HOME/panel-notes/notes` (normally `~/.local/share/panel-notes/notes`).
Deleted notes are moved to the adjacent `trash` directory. Back up this directory
to preserve your notes. No network connection is used.

If migrating from the standalone Panel Notes applet with UUID `panel-notes@local`,
remove the old panel instance before adding this one. Your existing notes remain
in the same data directory.

## Language

English and Swedish are included. Translations are welcome.

## License

MIT. See LICENSE.

## Editor

![GTK4 editor with automatic saving](editor.webp)

## Gnote import

![Gnote import dialog](import.webp)
