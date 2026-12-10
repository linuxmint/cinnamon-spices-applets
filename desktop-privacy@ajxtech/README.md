# Desktop Privacy

Hide Nemo desktop icons before a screen recording, demonstration, or screen share. Click the panel eye icon again to restore the previous desktop layout.

## Install and use

In Cinnamon, open **System Settings → Applets**, install **Desktop Privacy** from **Download**, then add it from **Manage**. Click the panel icon to hide or restore desktop icons. The context menu shows the current state and offers the same action.

Open **Configure** from the context menu to set an optional keyboard shortcut, show status text on horizontal panels, or enable notifications. These options start disabled. If Nemo desktop autostart is disabled, the panel shows a warning and explains the unavailable state in its tooltip.

## Compatibility

Requires Cinnamon 6.6 or newer and Nemo managing the desktop with a writable `desktop-layout` setting. The applet uses Cinnamon’s native settings for its preferences and Nemo’s existing layout setting for desktop icon visibility.

Tested on Linux Mint 22.3 with Cinnamon 6.6.9, Nemo 6.6.3, and X11. Panel keyboard navigation, actual multi-monitor rendering and restoration, and installation through Spices in a fresh account remain unverified. Wayland and other Mint, Cinnamon, or Nemo versions remain unverified. The applet targets Cinnamon.

## License

MIT License. [License notice](files/desktop-privacy@ajxtech/LICENSE)
