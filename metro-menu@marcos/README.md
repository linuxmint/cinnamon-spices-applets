# Metro Menu

A start menu for Cinnamon with Windows 8-style tiles that follow your theme colors, plus classic menu styles, live widgets and full-screen modes.

![Screenshot](screenshot.png)

## Menu styles

Pick one in **Settings > General > Menu appearance** or with the shirt icon inside the menu:

* **Metro**: tiles only (default). **Windows 10**: app list + tiles.
* **Classic – 1 column**, **Classic – 2 columns** and **Windows 7**: a classic list menu with a side banner.
* **Windows 8.1 – full screen**: the menu fills the work area, with tiles in groups that scroll horizontally, an applications screen in columns and an optional wallpaper background.
* **Windows 11**: a centered panel with search, pinned apps in a grid (drag one onto another to reorder), recommended apps and a user bar.

The appearance window also picks the **colors** (Vivid, Theme shades, Monochrome, Gray, Grayscale) and the **profile photo**, and saves your own **skins**.

## Tiles

Flat or rounded, medium or wide (and large, 2×2, in the full-screen mode: the clock shows the whole month, the weather shows the forecast and the next hours), in named groups; drag to reorder, right-click for the options (color, pin to panel, rename group...). The menu background opacity is adjustable.

## Widgets (Settings > Widgets, all off by default)

* **Clock and calendar** (click opens the month), **Quick notes**, **Tasks**.
* **Weather** with a live sky as the tile background (stars, moon phase, clouds, rain, snow), a detail window and an optional tile in the colors of the other tiles. It uses the internet only with the widget on **and** a city chosen: the city name goes to `geocoding-api.open-meteo.com` and the coordinates to `api.open-meteo.com`, through `curl`, at most every 30 minutes and only while the menu is open. The service sees your IP address.
* **Music player** for any MPRIS player (Spotify, Rhythmbox, VLC, browsers...). It only talks to the local session bus.
* **Rotating photos** from a folder. Photos are read in the background and cached as small thumbnails in `~/.cache/metro-menu/photos`.

## Search

Applications, system settings pages, system actions, folders and files (Nemo/Tracker index, `locate` or a direct search), a calculator and an optional "search the web" entry.

## Settings backup

Export and import all settings to `Documents/metro-menu-backup.json` (invalid values are ignored on import).

## Performance

Everything that does not change between openings is cached. If the menu ever feels slow, turn on **Settings > General > Diagnostics**, open the menu a few times and read `~/.cache/metro-menu/tempos.txt`: it shows how long each step took.

## Translations

The source language is English. Translations live in `po/`; a Brazilian Portuguese translation is included.

## Requirements

Cinnamon, `curl` (only for the weather widget). Tracker/Nemo search and the other helpers are optional.

<!-- mm:begin -->
## Credits and data sources

* Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0), free for non-commercial use.
* Everything else was written for this applet.

## License

Metro Menu is released under the [MIT License](LICENSE).

<!-- mm:end -->
