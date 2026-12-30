### v4.1.1~v20261230
* Minor bug fix.

### v4.1.0~v20261229
* Determines whether a theme exists or not.
* Includes a Monitor Selector in the context menu (using Gamma method). Many thanks to [Rodrigo Schmidt](https://github.com/LoboSchmidt)!
* Fixes [#9587](https://github.com/linuxmint/cinnamon-spices-applets/issues/9587).
* Closes [#9589](https://github.com/linuxmint/cinnamon-spices-applets/pull/9589).

### v4.0.0~v20261228
* New tab in settings: Themes.
* User can select Day / Night theme.

### v3.8.0~v20261223
* Repairs Gamma mode.
* Changes of method to know which screen and monitor are concerned.
* Modifies context menu to show actual screen and monitor.
* Wait 600 ms before applying the initial values to avoid bugs.
* Fixes [#9505](https://github.com/linuxmint/cinnamon-spices-applets/issues/9505)
* Fixes [#9508](https://github.com/linuxmint/cinnamon-spices-applets/issues/9508)

### v3.7.1~v20261221
* A few optimizations.

### v3.7.0~v20261218
* Complete rewrite of the `suncalc` library.

### v3.6.2~20261212
* Remove debug messages from `~/.xsession-errors` file.
* Code cleanup.

### v3.6.1~20261212
* Respect preset at startup.

### v3.6.0~20261209
* Do not reset to 100% at every startup.
* Presets in menu follow sliders values. (Cinnamon 6.6+)
* Fixes [#9445](https://github.com/linuxmint/cinnamon-spices-applets/issues/9445)
* Fixes [#9294](https://github.com/linuxmint/cinnamon-spices-applets/issues/9294)

### v3.5.0~20261206
* Use Cinnamon.find_program_in_path() when available.

### v3.4.4~20261128
* Change findProgramInPath script.

### v3.4.3~20261124
* Fixes some errors.

### v3.4.2~20261122
* Improves access to system settings.
* Fixes [#9326](https://github.com/linuxmint/cinnamon-spices-applets/issues/9326)

### v3.4.1~20261122
* Improves dependency checking.

### v3.4.0~20261109
* Check sunrise and sunset times more effectively.
* Takes better account of a smoothing duration set to 0.
* Many thanks to [undersound](https://github.com/undersound)!
* Related to [#9294](https://github.com/linuxmint/cinnamon-spices-applets/issues/9294), which is not entirely fixed for the moment.

### v3.3.4~20261109
* Ready for Cinnamon 6.8.
* The user can choose the method for detecting when the system exits sleep, hibernation, or suspend mode.
* Fixes [#9257](https://github.com/linuxmint/cinnamon-spices-applets/issues/9257)
* Fixes [#9253](https://github.com/linuxmint/cinnamon-spices-applets/issues/9253)

### v3.3.3~20261104
* Improves the resume-detect.sh script. Use it every 20 seconds instead of 30.

### v3.3.2~20261103
* Restart this applet after suspend or hibernation.
* Definitely fixes [#9175](https://github.com/linuxmint/cinnamon-spices-applets/issues/9175)

### v3.3.1~20261022
* Solves problem to access to `Configure...` option with Cinnamon 6.4.
* Fixes [#9132](https://github.com/linuxmint/cinnamon-spices-applets/issues/9132)

### v3.3.0~20260711
* User can set its own location (latitude and longitude).
* This location can be calculated using geolocation by IP.
* Ready for Linux Mint 23.

### v3.2.2~20260415
* Toggle on/off this applet middle-clicking on its icon.

### v3.2.1~20260317
* Fixed a major bug. The screen no longer stays blank when using Brightness and Temperature.

### v3.2.0~20260222
* Added option "Set all to 100% in full-screen mode". Useful for games and videos.

### v3.1.1~20260209
* Added CSS file stylesheet.css.
* Fixes [#8297](https://github.com/linuxmint/cinnamon-spices-applets/issues/8297)

### v3.1.0~20260205
* Corrects errors that occur when changing methods.
* Corrects errors due to translations.

### v3.0.4~20260205
* Minor bug fix.

### v3.0.3~20260204
* Bug fix: xsct now launches correctly on certain platforms.

### v3.0.2~20260203
* Asynchronously change of Screen Temperature.

### v3.0.1~20260202
* Now can display shortcuts in the menu.
* Improves translation.

### v3.0.0~20260201
* The user can choose between using Red-Green-Blue Gamma or using the Screen Temperature (K).
* To use the Screen Temperature, the user must install `xsct`.

### v2.7.2~20260125
* Improves the display of the menu.
* Code cleanup.

### v2.7.1~20260121
* Compatible with Cinnamon 6.6.
* Allows users to edit / add presets.
* Fixes [#8227](https://github.com/linuxmint/cinnamon-spices-applets/issues/8227)

### v2.7.0~20260107
* For cinnamon 6.6: Does not use the shellUtils library, to avoid any problem with Gio.UnixOutputStream.
* Thus, permanently fixes [#8111](https://github.com/linuxmint/cinnamon-spices-applets/issues/8111)

### v2.6.1~20251223
* Solves a problem with Gio.UnixOutputStream.
* Fixes [#8111](https://github.com/linuxmint/cinnamon-spices-applets/issues/8111)

### v2.6.0~20251212
* Use xlet-settings instead of cinnamon-settings to configure applet.

### v2.5.1~20251121
* Adds a symbolic icon.
* Adds in context menu the option "Toggle On/Off".

### v2.5.0~20251119
* Adds a shortcut to enable/disable this applet.
* New way to select the panel icon.

### V2.4.0~20251118
* Ability to add a shortcut for each preset.

### v2.3.3~20251106
* Improved stability.

### v2.3.2~20251022
* Displays the currently used preset in the tooltip.

### v2.3.1~20251013
* Allows you to set maximum values up to 200 in presets.

### v2.3.0~20250926
* The changes can now be applied smoothly.

### v2.2.0~20250902
* Presets are now accessible via the menu.

### v2.1.3~20250810
* Fixes [#7510](https://github.com/linuxmint/cinnamon-spices-applets/issues/7510)
* Return of option in General tab: "Apply when the number of monitors changes".

### v2.1.2~20250807
* Fixes [#7452](https://github.com/linuxmint/cinnamon-spices-applets/issues/7452)

### v2.1.1~20250806
* Fixes [#7452](https://github.com/linuxmint/cinnamon-spices-applets/issues/7452)

### v2.1.0~20250805
* Fixes [#7452](https://github.com/linuxmint/cinnamon-spices-applets/issues/7452)
* New option in General tab: "Apply when the number of monitors changes".

### v2.0.1~20250714
* Tooltip bugfix.


### v2.0.0~20250713
* Fully functional.
* From Cinnamon 6.4: Configure the presets, taking into account sunrise and sunset times if required.
* README.md file updated.
* CHANGELOG.md file created.
* New maintainer: @claudiux.
