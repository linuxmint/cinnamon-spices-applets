## Retro Start for Cinnamon

A two-pane start menu for the Cinnamon desktop environment similar to the Windows Vista menu that takes on the look of whatever desktop theme you use: Mint-L ("legacy"), Mint-Y, Mint-X, their dark and colored versions, and other themes (for Cinnamon 6.0 or later)

## Screenshots

![Menu](Menu.png)
![Look Settings](Menu-1.png)
![Dimensions Settings](Menu-2.png)
![Menu Settings](Menu-3.png)
![Links Settings](Menu-4.png)
![Power Button Settings](Menu-5.png)
![Panel Button Settings](Menu-6.png)

## Install

* Unpack it and run `./install.sh` (no administrator rights needed)
* Right-click the panel > **Applets** > choose **Retro Start** > press **+**

## Configurations

Right-click the button > **Configure**

* **Look:** follow the theme, your own colours, or Vista glass; highlight colour; see-through background; text size
* **Size:** pull the top or right edge of the open menu with the mouse, or type the sizes. Icon sizes
* **Menu:** what it opens with; All Programs as folders, categories or one A to Z list; search box at the top or bottom; links on the left, the right or hidden; descriptions; how many frequent programs
* **Links:** your picture, standing out over the top edge or inside the menu; choose which links show, and add your own (a folder, a file, a web address or a command)
* **Power** and **Panel button:** which buttons show; round button with the Mint logo in the theme's colour, in Mint green, in Vista blue, an icon or your own picture; text; shortcut; open by resting the pointer on it

Right-click a program in the menu to pin it, add it to the panel or desktop, or uninstall it

## Translations

The menu uses the translations that Linux Mint already has. If texts are in English, first install the language in System Settings > Languages > Install / Remove Languages, then log out and back in

The settings window needs a translation of its own.
Open `po/RetroStart@Yupy.pot` with Poedit, make a new translation, and save it as `retro-start.po`. Then, in the folder where you saved it:

L=${LANG%%.*}; mkdir -p ~/.local/share/locale/$L/LC_MESSAGES
msgfmt -o ~/.local/share/locale/$L/LC_MESSAGES/RetroStart@Yupy.mo retro-start.po

A text you translate there is also used in the menu, in place of the one from Linux Mint
