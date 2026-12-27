# Gemmifera

Clipboard history applet for the Cinnamon desktop (Linux Mint / LMDE).

Gemmifera monitors the clipboard through Cinnamon's own selection API, keeps a
bounded history of copied text, images, files/links and optional
self-contained formats, and restores any entry with one click. Image entries
get 16:9 thumbnails and a hover preview, while two optional count badges on
the panel icon show how many text-like and image entries are available.

The applet requires Cinnamon 6.6 or newer and is implemented 100% with the
standard Cinnamon 6.6 stack. It uses
only Cinnamon/Muffin, St, GIO, GLib and GdkPixbuf APIs plus the Python 3 and
Gtk 3.0 libraries that Cinnamon already ships. There are no third-party
dependencies, external tools, background daemons, network calls or downloads.

Gemmifera uses [Semantic Versioning](https://semver.org/); the current version
is listed in `metadata.json`.

| Item | Details |
| --- | --- |
| **UUID** | `gemmifera@SirafimsBrain` |
| **Supported Cinnamon** | 6.6 or newer (tested on LMDE 7, Cinnamon 6.6.9, X11) |
| **Dependencies** | None beyond a standard Cinnamon 6.6 installation (100% built on stock Cinnamon components) |
| **History storage** | Private user directory by default, or memory-only |
| **Interface languages** | English (source and fallback), Russian |
| **License** | GPL-3.0 |

---

## Usage

| Action | Result |
| --- | --- |
| Left-click the panel icon | Open or close the clipboard history menu |
| Click an entry | Restore it to the clipboard; it immediately becomes the first entry in the history |
| Hover an image entry | Show a 16:9 preview panel beside the menu (to the left when the menu is near the screen edge) |
| Click the pushpin button | Pin or unpin that entry (icon-only button with tooltip and accessible name) |
| Click the trash button | Delete that entry and its stored files; the menu stays open |
| Right-click the panel icon | Open the standard Cinnamon applet context menu (Configure, Remove, etc.) |
| Press `Alt+Super+V` | Toggle the history menu (default shortcut, configurable in the settings) |

Pinned entries are shown first in the menu, with a subtle tinted row
background and the slashed pushpin button on the right. The menu shows no
active-entry dot and no type icons: only image rows have a leading thumbnail,
with the image format and dimensions in the label (for example
`PNG 640 x 480`). Moving the pointer over the panel icon does not switch
between the history menu and the context menu.

A successful restore is silent; failed restores, missing copied files, a full
pin limit and pinned-entry evictions show a desktop notification.

## Features

### What is captured

Each clipboard change is classified into one kind. Duplicate content is
promoted to the top instead of creating a second row.

| Kind | Captured from | Restored as | Default |
| --- | --- | --- | --- |
| **Text** | `UTF8_STRING` and `text/plain;charset=utf-8` preferred over bare `text/plain` (UTF-8, with a windows-1252 fallback for legacy X11 sources), stored byte-for-byte including embedded NUL bytes; literal `\uXXXX` escapes are shown and restored as characters only when that opt-in Display option is enabled (stored entries stay verbatim) | `text/plain;charset=utf-8` | On |
| **Images** | Raster images offered as PNG, JPEG, WebP, BMP, TIFF or GIF, limited to formats with an installed gdk-pixbuf loader | PNG (PNG entries verbatim; other raster formats converted asynchronously, with fallback to the original bytes if conversion fails) | On |
| **Copied files and links** | `x-special/gnome-copied-files` (for example from Nemo) and `text/uri-list` | A copy file list, never a remembered cut; missing files are reported and skipped, and the restore is aborted if all files are gone | On |
| **Other formats** | Self-contained `text/html`, `application/xhtml+xml`, `image/svg+xml`, `application/json`, `text/csv` and `text/calendar` | Verbatim under the same MIME type | Off |

Copied images take priority over `text/uri-list` because browsers offer both
for a copied image. Application-private clipboard formats (which only make
sense while the source application is running) and unsupported format sets are
ignored and logged once per distinct format set.

### Limits and pinning

| Item | Limit / behaviour |
| --- | --- |
| **History size** | 10 entries by default, configurable from 1 to 100; oldest unpinned entries are removed first |
| **Pinned entries** | At most `history size - 1` (one entry when the history size is 1), so a new copy always enters the history; the newest entry is never removed by normal rotation |
| **Hard ceiling** | 100 entries including pinned ones; above it the oldest pinned entry is removed with a notification |
| **Memory-only budget** | 64 MiB of payloads; oldest unpinned entries are evicted, and if only pinned entries remain the oldest pinned entry is removed with a notification |
| **Text, file lists, other formats** | 4 MiB per item |
| **Images** | 32 MiB and 40 million pixels per item |
| **Index file** | At most 100 entries and 2 MiB; an oversized index is rejected on load |

Oversized items are skipped with a log message, never stored truncated. When
the history size is lowered below the number of pinned entries, the new limit
is saved and unpinned entries are trimmed; excess pin flags are cleared when
the index is loaded after a restart.

Pin and unpin update the row tint, button icon, tooltip and accessible name
in place, without rebuilding the open menu. Deleting an entry keeps the menu
open and removes both the row and its stored files.

### Storage and privacy

| Path (relative to `~/.local/share/gemmifera@SirafimsBrain/`) | Contents |
| --- | --- |
| `history.json` | Index with short previews, metadata, checksums and pin flags |
| `texts/` | Full text, copied-file lists and other-format payloads |
| `originals/` | Full-size original image bytes, left untouched |
| `thumbnails/` | Small 16:9 PNG preview images |

The data directory is created with mode `0700` and stored files with mode
`0600`, so clipboard contents are readable only by the current user. All
content I/O (reads, writes, deletions, image decoding and checksums) is
asynchronous and does not block the Cinnamon main loop. History indexes from
older versions are converted automatically; rotation and deletion remove the
matching files.

Clips marked as secrets by password managers (`x-kde-passwordmanagerhint`,
`application/x-kde-passwordmanagerhint`, `org.nspasteboard.concealedtype` and
`org.nspasteboard.transienttype`) are skipped by default. In persistent mode,
pinned entries are saved in the index and survive a Cinnamon restart.

**Memory-only mode** ("Keep history only in memory", off by default) keeps all
entries in RAM and writes nothing to disk; the history is lost when Cinnamon
closes. Switching this option clears the current history, including pinned
entries, and removes previously stored files, so only one storage mode is
active at a time. **Clear history** also removes pinned entries, originals and
thumbnails after a confirmation prompt.

### Panel icon, previews and appearance

- **Top-left badge** — number of text-like entries (text, copied files and
  other captured formats); **top-right badge** — number of image entries.
  The badges are shown by default and can be turned off with
  **Show item counts on the icon** on the **Display** tab. Both colours are
  configurable, and the digit size adapts to the icon size.
- **Thumbnails** — image rows show a fitted 16:9 thumbnail with a configurable
  height (64 px by default, 24–160 px); width follows the 16:9 ratio.
- **Hover preview** — a 178 × 100 px 16:9 panel with the image fitted inside.
- **Themes** — uses the active Cinnamon theme, neutral translucent overlays for
  pinned rows and hovered action buttons, and bare symbolic action buttons at
  rest; no light-only or dark-only palette colours are hardcoded. Bundled
  symbolic SVG action icons take the theme
  foreground colour and stay sharp at any scale, including HiDPI.
- **Localization** — English (source and fallback) and Russian, following the
  user's Cinnamon locale.

## Configuration

Right-click the panel icon and choose **Configure**. The settings window has
three tabs:

| Tab | Section | Setting | Default | Description |
| --- | --- | --- | --- | --- |
| **Settings** | History | History size | `10` (1–100 items) | Maximum number of entries kept in the history |
| **Settings** | History | Exclude secrets from history | On | Ignore clipboard content marked as secret by password managers |
| **Settings** | History | Capture text | On | Store plain text clips |
| **Settings** | History | Capture images | On | Store raster image clips |
| **Settings** | History | Capture copied files and links | On | Store file and URI-list clips |
| **Settings** | History | Capture other formats (HTML, SVG, JSON, CSV) | Off | Store the opt-in self-contained formats verbatim, including XHTML and iCalendar |
| **Settings** | History | Keep history only in memory | Off | Stay in RAM only; clears the history and stored files when toggled |
| **Settings** | History | Clear history | — | Button with confirmation; removes all entries, including pinned ones |
| **Settings** | Thumbnails | Thumbnail height | `64` px (24–160, step 8) | Height of image thumbnails; width follows 16:9 |
| **Settings** | Shortcuts | Open clipboard history | `Alt+Super+V` | Key combination that opens or closes the history menu |
| **Display** | Counts on the panel icon | Show item counts on the icon | On | Show the text-like and image counts over the panel icon |
| **Display** | Counts on the panel icon | Text count color / Image count color | `#ffffff` / `#ffffff` | Colours of the two numbers on the panel icon |
| **Display** | Transformation | Convert `\uXXXX` Unicode escapes | Off | Show and restore literal `\uXXXX` sequences in copied text as the characters they denote. Stored entries are not changed; off shows and restores the original text |
| **About** | About | Gemmifera icon / description | — | Application icon and summary |

## Requirements

- **Cinnamon 6.6 or newer.** `metadata.json` declares
  `"cinnamon-version": ["6.6"]`, which Cinnamon Spices reads as 6.6 and all
  later versions. Linux Mint 22, 22.1 and 22.2 ship older Cinnamon versions
  and do not get this applet. Tested on LMDE 7 with Cinnamon 6.6.9 in an X11
  session.
- **Zero third-party dependencies.** The applet is implemented 100% on the
  standard Cinnamon 6.6 installation: Cinnamon/Muffin's `Meta.Selection`,
  `St.Clipboard`, `GdkPixbuf`, GIO/GLib, and the `python3` + PyGObject Gtk 3.0
  libraries that Cinnamon already uses for its settings widgets (*Clear
  history* and *About*).
- No external binaries, daemons, libraries, packages or downloads are needed.

## Known limitations

- Only Cinnamon 6.6.9 on X11 (LMDE 7) has been tested; newer Cinnamon
  versions and other session types are unverified.
- In persistent mode, clipboard content is stored on disk in a private user
  directory until rotated out or cleared. Use memory-only mode if you do not
  want clipboard history written to disk.
- Secret filtering relies on MIME hints set by the source application.
  Password managers usually set them; browser extensions usually do not.
- Only raster formats with an installed gdk-pixbuf loader are captured as
  images. SVG and formats without a loader are ignored as images (SVG can be
  captured verbatim as an opt-in "other format").
- Items larger than the limits above are skipped with a log message; images
  with more than 40 million pixels are rejected.
- Restored entries are offered in a single format (text as
  `text/plain;charset=utf-8`, images as PNG, files as a copy file list).
  Applications that only understand the legacy `STRING` text target cannot
  paste restored text.
- Pinned entries do not survive *Clear history*, switching the memory-only
  option, or closing Cinnamon while in memory-only mode.

## Reporting issues

Please report bugs in the [cinnamon-spices-applets issue tracker](https://github.com/linuxmint/cinnamon-spices-applets/issues)
with a title starting with `gemmifera@SirafimsBrain:`. Include your Cinnamon
version, distribution, session type, reproduction steps, expected and actual
behaviour, and relevant messages from `~/.cinnamon/glass.log` or
`~/.xsession-errors`.

## Translations

Translations are welcome in the official
[cinnamon-spices-applets](https://github.com/linuxmint/cinnamon-spices-applets)
repository. The translation template and existing `.po` files live in
`files/gemmifera@SirafimsBrain/po/`.

## License

GPL-3.0 — see the `LICENSE` file included in the applet package.
