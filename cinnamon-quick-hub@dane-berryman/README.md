# Cinnamon Quick Hub

Quick Hub puts Wi-Fi, Bluetooth, VPN, sound, brightness, and power controls in one Cinnamon panel menu. Use the arrow beside a control to see its options. Right-click the applet and choose **Configure** to choose which controls appear.

Requires Cinnamon 6.8 or newer. Tested on Linux Mint 27 with Cinnamon 6.8.7 on X11.

- **Keep Awake** inhibits idle and automatic suspend while enabled.
- **Clock** adds a panel clock and calendar. The clock and keyboard shortcut are configurable.
- **Tray Overflow** groups status icons. Enable it in the applet settings. On X11, the stock System Tray keeps legacy XEmbed icons when it is active.
- **KDE Connect** offers actions for paired devices when KDE Connect is available. The action dialogs use Python 3, PyGObject, and GTK 3.
- External monitor brightness and contrast require `ddcutil` and a DDC/CI-compatible monitor. The optional fan control works with `fw-fanctrl`.

Quick Hub is based on Quick Settings for Linux Mint by Lucio Torelli. Tray Overflow is adapted from electricar's applet and Cinnamon's XApp Status Applet. The package includes the GPL-2.0-or-later license and attribution notices.
