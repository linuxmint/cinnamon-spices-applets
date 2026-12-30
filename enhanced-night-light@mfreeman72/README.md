# Enhanced Night Light

Enhanced Night Light is a Cinnamon applet forked from [QRedshift Cinnamon](https://github.com/raphaelquintao/QRedshiftCinnamon) by Raphael Quintão (raphaelquintao). It controls Cinnamon's built-in Night Light instead of Redshift.

## Installation

Install **Enhanced Night Light** from Cinnamon's Applet manager (**System Settings > Applets**), or install it from Cinnamon Spices. Then add it to a panel.

Supported Cinnamon versions: 6.4, 6.6, and 6.8.

On first run, the applet copies the current Night Light settings (enabled state, schedule mode, temperature, times, and coordinates) into its own settings. It does not change Night Light until you enable the applet.

## Remote location and privacy

**Remote Location** is enabled by default. When it is enabled, the applet sends a GET request to `https://geolocation-db.com/json/` at startup and when you click **Update Location**.

The request runs with `curl`. It sends no form data, query parameters, or account information. The service sees your IP address and returns approximate latitude and longitude for that address. The applet stores those coordinates in its settings and in Cinnamon's Night Light last-coordinates setting. Use these coordinates for automatic sunrise and sunset times.

You can turn off **Remote Location** and enter latitude and longitude manually. Remote Location needs the `curl` command. If `curl` is not installed, automatic location lookup does not work, but manual coordinates still work.

## Features

- Day and night enabled switches.
- Day and night color temperature sliders (1000–10000 K).
- Day and night brightness sliders, using Cinnamon's screen brightness when a controllable backlight is present.
- Manual night start and end times, or automatic sunrise and sunset times from latitude and longitude.
- Smooth transition with configurable duration.
- Panel label and tooltip with status, temperature, and brightness.
- Keyboard shortcuts and scroll actions for toggling, brightness, and temperature.
- Enable at startup, works on X11 and Wayland.
- Syncs with Night Light changes from other sources, such as Cinnamon's built-in Night Light applet.
- Symbolic or custom panel icon.

## Limitations

- **Gamma is not supported.** Cinnamon Night Light changes color temperature and schedule, but it cannot change gamma. Gamma controls are therefore not included.
- Night Light supports color temperatures from 1000 K to 10000 K. The applet drives Night Light's always-on mode with a computed temperature to emulate day and night temperatures and smooth transitions.
- The Night Light daemon ignores temperature changes of 10 K or less, so the applet changes temperature in 50 K steps.
- Brightness is available only when Cinnamon can control the screen backlight.
- Automatic sunrise and sunset times use the system time zone, the same as Cinnamon Night Light.

## License and attribution

Enhanced Night Light is licensed under the Apache License, Version 2.0. The license text is in `LICENSE.txt` at the project root and in `files/enhanced-night-light@mfreeman72/LICENSE.txt`.

This project is a fork of [QRedshift Cinnamon](https://github.com/raphaelquintao/QRedshiftCinnamon) by Raphael Quintão, Copyright 2019 Raphael Quintão, also licensed under the Apache License, Version 2.0. The original license text is kept unchanged in `LICENSE.txt`.

Changes from QRedshift include:

- Control Cinnamon's built-in Night Light instead of Redshift.
- Control screen brightness through Cinnamon's screen brightness D-Bus service.
- Remove gamma support because Cinnamon Night Light cannot change gamma.
- Add new settings, icons, schedule logic, and translations for Enhanced Night Light.

Modified QRedshift files have a notice at the top of the file. See `NOTICE.txt` for details on the changes and attribution.

The sunrise and sunset calculation uses the public-domain NOAA Solar Calculator formulas. The applet icons are original artwork for this project.
