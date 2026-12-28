<img src="https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/files/atlas-meteo@fran/icons/logo.svg" width="128" alt="Atlas Meteo logo: a sun behind the Earth and a cloud">

# Atlas Meteo

**English** · [Français](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/atlas-meteo%40fran/README.fr.md)

**Weather for the whole world in your Cinnamon panel: a 15-day forecast, rain in the next hour, official warnings, an animated globe and clickable maps of every country.**

An applet for the Cinnamon desktop (Linux Mint), in English, French, German, Italian, Portuguese and Spanish. No account, no API key.

![Atlas Meteo window for New York: official warning, current conditions, rain in the next hour, next 24 hours and 15-day forecast](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot.png)

![The globe moves from Paris to Tokyo and zooms in, then shows the weather of the nearby cities](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-flight.gif)

The panel shows the weather icon and the temperature. Click it to open the full forecast.

## Features

- **Panel**: icon and temperature, `☂ 14:25` when rain is coming within the hour, `⚠` for an orange or red warning.
- **Current conditions**: temperature, feels like, wind and gusts, humidity, pressure, UV index, visibility, sunrise and sunset.
- **Rain in the next hour**, in 15-minute steps: France and its neighbours (Météo-France AROME), Central Europe (DWD ICON-D2), United States and southern Canada (NOAA HRRR). Elsewhere it says “Not available” rather than guessing.
- **Official warnings** from national weather services (Europe and the United States), with their full text and a notification from the orange level.
- **15 days**: day and night icons, rain, temperature bars, wind, and hour-by-hour details for each day.
- **Confidence index** from 1 to 5: how well the 51 scenarios of the ECMWF ensemble agree.
- **Animated globe**: it moves to the city you choose and zooms in on it, shows the night in real time and the current weather of the main cities.
- **Clickable maps of every country**: click anywhere on the globe, or on a city, to get the forecast there. France also has its own map, with regions coloured by temperature.
- **Three window sizes**: compact, medium or full, with the small slider at the bottom right of the forecast.
- **Search and favourites**, with the current weather of each favourite.
- **Eight colour themes**: Night, Graphite, Black, Aurora, Dusk, Lavender, Daylight and Paper, with the palette icon next to the slider.
- **Tooltips** on the weather icons and the confidence bars.
- **Release notes**: click the version number.
- **Units**: °C or °F; km/h, mph, m/s, knots or Beaufort; hPa, inHg or mmHg; mm or inches; 24-hour or AM/PM. They follow your region by default.
- **Reliable**: refreshes as soon as the network is back, and falls back to MET Norway if Open-Meteo does not respond.

## Screenshots

**In the panel: rain, orange warning and temperature**

![In the panel: rain, orange warning and temperature](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-panel.png)

**Official warnings for New York, with their full text**

![Official warnings for New York, with their full text](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-warnings.png)

**The compact window in the eight colour themes**

![The compact window in the eight colour themes](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-themes.png)

**The globe in flight, with the night in real time**

![The globe in flight, with the night in real time](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-globe.png)

**Current weather of the main cities of a country**

![Current weather of the main cities of a country](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-country.png)

**Detailed map of France**

![Detailed map of France](https://github.com/linuxmint/cinnamon-spices-applets/raw/master/atlas-meteo%40fran/screenshot-france.png)

## Requirements

- The **Cinnamon** desktop, version 6.0 or later (Linux Mint 21.3 or later). Tested on Linux Mint 27 (Cinnamon 6.8, X11 and Wayland), 22.3 (Cinnamon 6.6) and 21.3 (Cinnamon 6.0).
- An Internet connection.

## Installation

Open **System Settings → Applets → Download**, search for **Atlas Meteo** and install it, then add it to the panel from the **Manage** tab.

## Settings

On first launch, the place is guessed from your time zone, without any geolocation request. Search for your city to change it.
Everything else is in *right-click → Configure*: units, language, window size, colour theme, keyboard shortcut, panel display, notifications, warnings, globe animation and update intervals.

## Data sources

All free, without an API key:

- **Forecast, rain in the next hour, confidence index, place search**: [Open-Meteo](https://open-meteo.com) (CC BY 4.0).
- **Backup forecast**: [MET Norway](https://api.met.no) (CC BY 4.0).
- **Warnings**: [MeteoAlarm](https://meteoalarm.org) (EUMETNET, CC BY 4.0), DWD via [Bright Sky](https://brightsky.dev), [National Weather Service](https://www.weather.gov). Warning areas (`alertzones.json`) are simplified: very close to a boundary, the neighbouring area's warning may be shown.
- **Place names**: [GeoNames](https://www.geonames.org) (CC BY 4.0), through Open-Meteo, and [geo.api.gouv.fr](https://geo.api.gouv.fr) for French towns. Outside France, a click on the map is named from a list of cities bundled with the applet.
- **Maps**: [Natural Earth](https://www.naturalearthdata.com) (public domain) and [france-geojson](https://github.com/gregoiredavid/france-geojson) (IGN), prepared by `tools/build_meteo_assets.py`.

The coordinates of the places shown and the text of your searches are sent to these services, nothing else.
Forecasts and warnings are for information only: in case of danger, follow the instructions of the authorities.

## Reporting a problem

Menu ⋮ → *Report a problem* opens a pre-filled GitHub form. The applet sends nothing itself, and shows the technical information first: versions, language, units, screen, processor, recent errors. Places, coordinates, favourites and searches are removed.

## Translations

English and French are maintained by the author. German, Italian, Portuguese (Brazilian spelling) and Spanish were written with Claude and have not been proofread by native speakers yet: corrections are welcome.

Copy `po/atlas-meteo@fran.pot` to `po/<language>.po`, translate it, then run `tools/update_po.py` from the repository.
The applet reads the `.po` files directly. The settings window needs the compiled file:

```bash
mkdir -p ~/.local/share/locale/fr/LC_MESSAGES
msgfmt -o ~/.local/share/locale/fr/LC_MESSAGES/atlas-meteo@fran.mo atlas-meteo@fran/po/fr.po
```

## Credits and licence

Created by **François Billard**. ✦ **Made with Claude**: developed with the help of Claude (Anthropic), designed, tested and approved by the author.

Code under the MIT licence, see [LICENSE](https://github.com/linuxmint/cinnamon-spices-applets/blob/master/atlas-meteo%40fran/files/atlas-meteo@fran/LICENSE). Data under the licences listed above.
