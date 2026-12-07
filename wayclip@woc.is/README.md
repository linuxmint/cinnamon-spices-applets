# Wayclip

Clipboard history for Cinnamon on **Wayland** (made for Linux Mint 27).

Wayclip keeps a history of the clipboard (Ctrl+C → Ctrl+V) and of the mouse
selection (select → middle click). It runs inside Cinnamon and listens to
clipboard events through Muffin's `MetaSelection` API, so it works on Wayland
without polling. (Standalone Wayland clipboard managers need the data-control
protocol, which Cinnamon's compositor does not provide.)

## Features

- Two columns, one per clipboard, with the current entry highlighted.
  Click an entry to put it back. The window closes and you can paste.
- Long texts open in full in a scrollable view, images in a larger size.
- Drag entries from one clipboard to the other (copy or move).
- Optional merge mode: one history, paste anything with Ctrl+V or middle click.
- Images (PNG) with thumbnails. QR and bar codes in copied images can be
  turned into text with one click (needs `zbar-tools`:
  `sudo apt install zbar-tools`).
- History saved to disk (default `~/.local/state/wayclip`, files private to
  you), can be switched off.
- Keeps the clipboard when the source application closes.
- Content marked as secret by password managers is never stored.
- Ctrl+Alt+H opens the window. It works with arrows, Tab, Enter, Delete, Q, V and Esc. K searches. X shows or hides the contents. Ctrl+Z brings back a deleted entry. F adds an entry to the favorites.
- Files copied in a file manager stay in the history and can be pasted again in the file manager.
- API tokens and private keys are never saved and disappear from the history and the clipboard after a minute. The patterns can be edited.
- Favorites in a panel at the right edge of the window. They are saved to disk even when the history is not, and clearing the history keeps them.
- English and Czech.

Requires Cinnamon 6.8 in a Wayland session.

Source and issues: https://github.com/wociscz/wayclip

© woc.is · GPL-3.0-or-later
