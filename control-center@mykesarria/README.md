# Control Center

Everything you reach for during the day, one click away: Wi-Fi, Bluetooth, sound, brightness, music,
notifications and power, in a single popup that follows your Cinnamon theme, light or dark.

## What you can do

- **Connect:** choose a Wi-Fi network, a Bluetooth device or a saved VPN without opening the system settings.
- **Sound:** change the volume and the microphone, and switch between speakers and headphones.
- **Brightness:** adjust the laptop screen, the keyboard light and external monitors that support it.
- **Music and video:** see the cover, pause, skip and move along the track of any player, browsers included.
- **Notifications:** read again what you missed in this session, or turn on Do not disturb.
- **Power:** see the batteries, change the power mode and limit the charge on laptops that support it.
- **Devices:** remove USB drives safely, check the print queue and choose how monitors are used.
- **Session:** lock, log out or shut down.

A control appears only when your computer has the hardware or service for it.

## How to use

1. Add **Control Center** to the panel and click it.
2. Click a tile to turn it on or off. Click its arrow to see networks, devices and other options.
3. Right-click the applet and choose **Configure** to make it yours: which tiles appear and their order, the
   accent color, the size, a keyboard shortcut, and buttons for your own applications and commands.

The whole popup also works from the keyboard: `Tab` to move, `Enter` to choose, `Esc` to go back.
It works next to Cinnamon's own applets and does not change them.
Available in English, Spanish and Portuguese.

## Optional packages

Nothing here is required. Without a package, only its control is missing or reduced.

| Package | Used for |
| --- | --- |
| `blueman` | Pairing Bluetooth devices |
| `ddcutil` | Brightness of external monitors; your user needs access to the I2C devices |
| `power-profiles-daemon` | Power mode |
| `python3-cups` or `cups-client` | Print queue |
| `nm-connection-editor` or `network-manager-gnome` | Editing and deleting virtual networks |
| `system-config-printer` | Managing printers and print jobs |

## Good to know

- Airplane mode turns off Wi-Fi and Bluetooth and keeps cable connections. It does not control mobile broadband.
- During Do not disturb, Cinnamon discards new notifications. The applet keeps a copy only for applications that
  still have one in the history; the others are lost, urgent ones included.
- The notification history lasts until you log out and is never written to disk.
- Virtual networks created by other programs, such as libvirt or Docker, are only listed. Those saved in
  NetworkManager can be connected and disconnected.
- New VPNs and company Wi-Fi (802.1X) open the system settings.
- No telemetry. The applet itself loads only one thing from the web: a media cover, when the player gives an
  internet address for it.

## Tested on

| System | Cinnamon |
| --- | --- |
| LMDE 7 | 6.6.9, X11, in daily use on a laptop |
| Linux Mint 22.3 | 6.6.9, X11 |
| Linux Mint 27 | 6.8.7, X11 and Wayland |

Not tested with real equipment yet: WPA3, hidden networks, networks with a sign-in page and VPNs with their own plugins.

## Problems and suggestions

Bug reports, corrections and tips are welcome at <mykesarria@gmail.com>.

For a problem, press `Alt+F2`, type `lg` and look for `Control Center` in the Log tab. Include those lines, your
Cinnamon version and your distribution. Remove names of networks or devices that you do not want to share.
