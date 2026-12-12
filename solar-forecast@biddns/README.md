# Solar forecast

A Cinnamon panel applet that forecasts the energy yield of your photovoltaic system for the next 7 days.

![screenshot](screenshot.png)

## Features

- **7-day forecast** in kWh per day, shown in the panel (today's yield) and in a popup with a **bar chart**, sunshine hours and irradiation on the tilted module surface.
- **Evening notification** when the next day is expected to be a high-yield day (configurable time and threshold).
- **Automatic location** (via IP address) with a manual fallback.
- **Setup dialog** for capacity (kWp), tilt, orientation (azimuth), efficiency and more. Changes apply immediately, there is no save button.
- Translated into English and German; further translations are welcome.

## How it works

The applet requests hourly irradiation on the tilted plane (`global_tilted_irradiance`), the air temperature and the daily sunshine duration from the free [Open-Meteo](https://open-meteo.com/) forecast API, using your tilt and azimuth. The hourly power is estimated as

```
P = kWp × (G / 1000 W/m²) × temperature factor × system efficiency
```

with the cell temperature approximated from air temperature and irradiation. The daily yield is the sum over all hours. The result is an estimate: compare it with your inverter's real yield for a few weeks and adjust the *system efficiency* setting.

## Settings

| Setting | Meaning |
| --- | --- |
| Installed capacity | Peak power of the modules in kWp |
| Tilt | 0° = flat, 90° = vertical |
| Orientation | Azimuth: 180° = south, 90° = east, 270° = west, 0° = north |
| Detect location automatically | Uses your IP address, otherwise the manual coordinates are used |
| Notification | Time of day and the daily yield (kWh) from which a day counts as high-yield; bars above the threshold are green |
| System efficiency | Inverter, cables, soiling, shading (default 0.88) |
| Module temperature loss | Power loss per Kelvin above 25 °C cell temperature (default 0.35 %/K) |

## Requirements

- Cinnamon
- `curl` (installed by default on Linux Mint)
- An internet connection

## Privacy

The applet contacts the following services. Nothing is sent to the author of this applet.

- `api.open-meteo.com`: receives the coordinates used for the forecast (and your tilt and azimuth) as well as your IP address, as with any web request. See the [Open-Meteo terms](https://open-meteo.com/en/terms); the free API is meant for non-commercial use.
- `ipwho.is` (fallback: `ipapi.co`): only contacted if *Detect location automatically* is enabled. These services see your IP address and return an approximate location. IP-based locations can be off by several kilometres and are wrong when you use a VPN.

If you do not want any IP-based lookup, switch off *Detect location automatically* in the settings and enter your coordinates manually. The coordinates are then only sent to Open-Meteo.

## Translations

The translation template is `po/solar-forecast@biddns.pot`. The decimal separator is translatable as well (msgid `.`).
