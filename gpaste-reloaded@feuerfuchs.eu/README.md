<div align="center">

<img src="docs/banner.svg" alt="GPaste Reloaded: your clipboard history in the panel. Search, pin, preview, paste" width="100%">

<img src="docs/t-cinnamon.svg" alt="Cinnamon 6.4 and later" height="28">&nbsp;
<img src="docs/t-gpaste.svg" alt="Works with GPaste 50" height="28">&nbsp;
<img src="docs/t-keys.svg" alt="Keyboard friendly" height="28">

**GPaste is a clipboard manager. This applet puts its history in your panel**: find any entry as you type, pin
the texts you paste often, see copied images, and paste without leaving the keyboard.

</div>

This is a completely re-written GPaste applet based on the
[GNOME Shell extension](https://github.com/Keruspe/GPaste/tree/master/src/gnome-shell).

<img src="docs/h-search.svg" alt="Find it as you type" width="100%">

Open the menu (click the icon or press **Super+H**) and start typing. The list narrows with every key and the
matching parts are underlined. Words can come in any order: `git rea` finds `git commit -m "Fix typo in README"`.
Press **Enter** to take the first match.

<img src="docs/search.webp" alt="Typing in the menu narrows the history to matching entries; Enter puts the entry in the clipboard and it is pasted into the Notes window" width="100%">

With **Paste automatically after selecting an item** switched on (off by default), the entry is also pasted into the
window you were working in, as in the recording above.

<img src="docs/h-pin.svg" alt="Pin it, preview it, tidy up" width="100%">

<table><tr>
<td width="46%" valign="top"><img src="docs/pin.webp" alt="Pinning an entry moves a copy to the Pinned section at the top; deleting an entry folds it away; copied images show a preview" width="100%"></td>
<td valign="top">

**📌 Pin** a text and it stays at the top of the menu, even after it leaves the history or the history is emptied:
a signature, an address, a command you use every day. Click the pin again to unpin it.

**Image previews**: when GPaste keeps images (image support on in GPaste's settings), they appear as
small pictures with their size, instead of `[Image, 640 x 400]`.

**Delete** an entry with its ⓧ button. It folds away and the list closes the gap.

The entry currently in the clipboard is shown in **bold**.

</td>
</tr></table>

<img src="docs/h-keys.svg" alt="Keyboard all the way" width="100%">

<table><tr>
<td valign="top">

| Key | In the menu |
| --- | --- |
| *typing* | search (also when a row has the focus) |
| **↓ / ↑** | move between the search field and the rows |
| **Home / End** | first / last row |
| **Enter** | put the first match (or the focused row) in the clipboard |
| **Alt+1 … Alt+9** | take one of the first nine rows directly |
| **Ctrl+P** | pin or unpin the focused row |
| **Delete** | remove the focused row |
| **Esc** | clear the search, then close the menu |

Long lists scroll, and the list follows the keyboard focus with a short glide.

</td>
<td width="46%" valign="top"><img src="docs/keys.webp" alt="Moving through the list with the arrow keys, searching, and picking an entry with Alt+3" width="100%"></td>
</tr></table>

<img src="docs/h-features.svg" alt="What you get" width="100%">

<table>
<tr>
<td width="33%" valign="top"><img src="docs/i-search.svg" width="52" alt=""><br><b>Instant search</b><br>The whole history is searched as you type, not only the entries shown, with no round trip to GPaste per key.</td>
<td width="33%" valign="top"><img src="docs/i-pin.svg" width="52" alt=""><br><b>Pinned entries</b><br>Kept by the applet, so they survive <i>Empty history</i> and a full history. Searched like the rest.</td>
<td width="33%" valign="top"><img src="docs/i-image.svg" width="52" alt=""><br><b>Image previews</b><br>Thumbnails of copied pictures, loaded in the background. Size from 16 to 128 px.</td>
</tr>
<tr>
<td valign="top"><img src="docs/i-keyboard.svg" width="52" alt=""><br><b>Keyboard friendly</b><br>Arrows, Enter, Alt+1…9, Ctrl+P, Delete, Esc. Typing on a row goes to the search field.</td>
<td valign="top"><img src="docs/i-paste.svg" width="52" alt=""><br><b>Paste for you</b><br>Optional: after you pick an entry, Ctrl+V, Shift+Insert or Ctrl+Shift+V is sent to your window (X11).</td>
<td valign="top"><img src="docs/i-list.svg" width="52" alt=""><br><b>Scrolls when long</b><br>The list stops growing at a height you choose (60 % of the screen by default) and scrolls.</td>
</tr>
<tr>
<td valign="top"><img src="docs/i-motion.svg" width="52" alt=""><br><b>Smooth</b><br>Rows slide in when the menu opens, deleted rows fold away, pinned rows ease in. Can be switched off.</td>
<td valign="top"><img src="docs/i-sliders.svg" width="52" alt=""><br><b>Clearer settings</b><br>Two pages, <i>Menu</i> and <i>Behaviour</i>, with switches and a short key reference.</td>
<td valign="top"><img src="docs/i-layers.svg" width="52" alt=""><br><b>Everything as before</b><br>Several histories, <i>New item</i>, <i>Empty history</i>, tracking switch, reverse order, GPaste's own window.</td>
</tr>
</table>

<img src="docs/h-settings.svg" alt="Settings" width="100%">

<div align="center"><img src="docs/settings.webp" alt="The applet's settings: the Menu page and the Behaviour page" width="100%"></div>

Right-click the applet → **Configure**.

| Setting | Default |
| --- | --- |
| Show tray icon, even when the applet is not in use | on |
| Display 'Track clipboard changes', search bar, 'New item', 'Empty history' | on |
| Display 'GPaste Main Program' | off |
| Reverse history order (newest at bottom) | off |
| Show pinned items | on |
| Show previews of copied images, preview size | on, 40 px |
| Maximum height of the list before it scrolls | 60 % of the screen |
| Animate the list | on |
| Paste automatically after selecting an item, keys used to paste | off, Ctrl+V |
| Show history (key binding) | Super+H |

How many entries are listed and how many characters each shows come from GPaste's own settings
(*max-displayed-history-size*, *element-size*).

<img src="docs/h-install.svg" alt="Install" width="100%">

The easiest way to install any applet is in **System Settings → Applets → Download**: search for "gpaste".

After installing this applet, you will need to install the GPaste application and daemon using your software manager.

* For Linux Mint or other Ubuntu-based distros, install the packages "gpaste-2" and "gir1.2-gpaste-2" or "gpaste" and "gir1.2-gpaste-1.0" on older versions.
* For Arch-based distros, install the package "gpaste".
* Other distros: Check if there's a package for GPaste. If there isn't, check the GitHub page linked below.

Finally, make sure that the GPaste daemon is running. To do this, you can either reboot your computer or restart
Cinnamon (right click on the panel and click "Troubleshoot" -> "Restart Cinnamon").

To see images in the history, switch on image support in GPaste's settings (GPaste Main Program).

<img src="docs/h-how.svg" alt="How it works" width="100%">

- The applet talks to the GPaste daemon over D-Bus through GPaste's own library (`gir1.2-gpaste-2`).
- When the history changes while the menu is closed, nothing is read; the whole history is read in one call
  (`get_history`) the next time the menu opens. Search then works on that copy.
- For entries that look like an image, the applet asks GPaste for the kind and the file of the picture (kept in
  `~/.local/share/gpaste/images/`); the preview is loaded by Cinnamon in the background.
- Pinned texts are saved with the applet's settings, not in GPaste's history. Images and passwords cannot be pinned.
- Automatic paste uses a virtual keyboard from Cinnamon, so no extra program is needed.

<img src="docs/h-more.svg" alt="Good to know" width="100%">

- Automatic paste sends keys to whatever window has the focus once the menu closes. Terminals usually want
  Shift+Insert or Ctrl+Shift+V.
- GPaste Github page: https://github.com/Keruspe/GPaste
