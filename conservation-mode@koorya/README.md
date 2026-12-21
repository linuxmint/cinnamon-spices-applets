# Battery Conservation Mode

One-click switch for Lenovo battery conservation mode, with its state shown in the panel.

Conservation mode keeps the battery partly charged (about 55–80 %, depending on the model) while the laptop is on AC power, which extends battery life.

- Half-full battery with a limit mark: conservation mode is **on**, charging is limited.
- Full battery: conservation mode is **off**, the battery charges to 100 %.
- Orange battery with a limit mark: conservation mode is on, but the battery is charged above the limit (for example, the mode was turned on at 100 %). While plugged in, the laptop keeps it that full. Unplug the charger and let the battery discharge to the limit.
- Click the icon to switch.

The limit depends on the model (about 60 % or 80 %) and is not reported by the driver. Set it in the applet settings (default 80 %) to the level at which your battery stops charging.

## Switching without a password

By default only root may change conservation mode, so every switch asks for the administrator password. The first time you click, the applet offers to install a small udev rule (`/etc/udev/rules.d/90-ideapad-conservation-mode.rules`) that gives your user's primary group write access to the `conservation_mode` file. This asks for the password once; after that, switching takes one click.

You can also set it up, or remove the rule, from the applet settings or its right-click menu. If you prefer not to install the rule, choose **Just this time**, which asks for the password for a single switch.

## Compatibility

Works on Lenovo laptops whose battery conservation mode is exposed by the `ideapad_laptop` kernel driver (`/sys/bus/platform/drivers/ideapad_acpi/*/conservation_mode`): IdeaPad, Yoga, Legion, ThinkBook, V-series and similar.

On other computers the applet shows a warning icon; clicking it explains why the mode is not available (not a Lenovo, driver not loaded, or the model has no such setting). ThinkPads limit charging through `charge_control_end_threshold` instead, which this applet does not control.
