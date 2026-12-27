# Taskbar Widgets

Want your CPU, RAM, GPU, temperatures, weather and battery on the Linux Mint taskbar without lining up five separate applets? This is one applet that does the lot. Pick the widgets you care about and drag them into the order you like.

![Linux Mint taskbar showing weather, uptime, CPU, RAM, GPU, keyboard and mouse battery and Claude Code usage](screenshot.png)

## What it can show

- **System monitor:** CPU usage, temperature and speed, RAM, swap, GPU (AMD and NVIDIA), fan speed, load, uptime
- **Weather:** current temperature and conditions for your city, no account or API key
- **Laptop battery:** charge, time left, watts and battery health
- **Wireless devices:** keyboard, mouse and headset battery, with exact percentages for many Logitech devices
- **Disk and network:** free space, read and write speed, download, upload, Wi-Fi signal
- **Claude Code:** how much of your weekly usage limit is gone, and when it resets
- **Anything else:** a clock, or the output of your own command

## Every widget

Turn on as many as you like, in any order, as many times as you like.

| Widget | What it shows | You can choose |
|---|---|---|
| Weather | Condition icon, temperature, today's low/high | city, units, small text |
| Laptop battery | Charge % | battery |
| Battery time left | Estimated time until empty, or until full while charging | |
| Battery watts | Power drawn from the battery, or going in while charging | |
| Battery health | Full charge today compared with new, charge cycles in the tooltip | |
| Keyboard, mouse or headset battery | Charge of a wireless device | device |
| CPU usage / temperature / speed | %, °C, average GHz | sensor |
| RAM / Swap | % used, GB in the tooltip | |
| GPU usage / temperature / memory / watts | AMD via sysfs, NVIDIA via nvidia-smi | sensor |
| Fan speed | Turns per minute, where the board reports it | sensor |
| Disk space / activity | % used of a drive, read and write speed | drive |
| Network download / upload | Speed | connection |
| Wi-Fi signal | Strength in %, dBm in the tooltip | |
| Uptime / Load average | Time since boot, 1 minute load | |
| Clock or date | Ready-made or your own format | format |
| Claude weekly limit | Weekly usage limit %, days to reset | |
| Custom command | First line of any shell command; a bare 0 to 100 fills a ring | the command |

Each widget can be drawn as a ring, bar, history graph, weather icon, clock face or plain text, with its own caption and colour.

Compact mode (on by default) uses short names such as KB, MS, UPT, WX and CL, and tighter spacing. Turn it off under Look for full names.

## Setting it up

On first start Taskbar Widgets looks at the computer and keeps the widgets it can fill: battery widgets on a laptop, GPU only if there is a readable one, Claude only if Claude Code is installed.

**Weather location:** click **Set city** on the panel. Take the suggested city from your time zone, or type yours and pick it from the list. To change it later, click the strip (or right click it) and choose **Weather location**.

**Widgets:** click the strip > **Add or change widgets**. Click a widget to unfold its options, use the arrows to reorder, the minus to take it off the panel, and **Add** to put another one on. Clicking a line in the menu opens that widget directly.

**Look**, **Clicks and warnings** and **Advanced** hold colours, sizes, click actions, warning levels and update times.

**Drag to reorder:** hold the left button on a widget, drag it sideways and let go. A white line shows where it will land. Switch this off under Clicks and warnings if you prefer.

## Claude Code usage

Claude Code sends your plan's usage limits to its status line command. Taskbar Widgets ships a small status line script that saves them where the applet can read them.

Click the Claude widget and press **Connect Claude Code**. It backs up `~/.claude/settings.json`, adds the script and the hooks for the buddy below, and keeps a status line you already have. **Disconnect** takes out only what it added.

To do it by hand instead, add this to `~/.claude/settings.json`:

```json
"statusLine": {
  "type": "command",
  "command": "python3 ~/.local/share/cinnamon/applets/taskbar-widgets@puneet/claude-statusline.py"
}
```

If you already have a status line, keep it and chain it:

```json
"command": "python3 ~/.local/share/cinnamon/applets/taskbar-widgets@puneet/claude-statusline.py --chain 'your existing command'"
```

The figure updates while a Claude Code session is open. When the reading is older than 6 hours (adjustable) the widget dims, and after the reset time passes it shows 0%.

## Claude buddy

An optional pixel critter in Claude's clay colour. It hammers away while a Claude Code session is working, holds up a "!" when one is waiting for your answer or a permission, blinks when idle and sleeps when no session is running. From 1 December to 6 January it wears a Santa hat and has a little Christmas tree beside it. To use it, set **Draw as** to "Claude buddy (animated)" on the Claude weekly limit widget: the critter takes the place of the ring, with the % beside it.

It learns what Claude Code is doing from a small hook script, `claude-activity.py`. The Connect button sets it up. By hand: add it to `~/.claude/settings.json` under `"hooks"` for each of these events: `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Notification`, `Stop`, `SessionStart` and `SessionEnd` (use `"matcher": "*"` for the two tool events):

```json
{ "type": "command", "async": true, "timeout": 5,
  "command": "python3 -I -S ~/.local/share/cinnamon/applets/taskbar-widgets@puneet/claude-activity.py" }
```

The script writes `~/.cache/taskbar-widgets/claude-activity.json`, takes about 15 ms, prints nothing and never blocks Claude Code. If you interrupt Claude and walk away, the buddy keeps hammering for up to 20 minutes before it settles.

## Logitech mice and keyboards

For some Logitech devices on a Unifying or Bolt receiver, the Linux driver only reports a coarse level such as "Full". Taskbar Widgets asks the device for its exact percentage over HID++ using the bundled `logi_battery.py`. This needs read and write access to the receiver's `/dev/hidraw` node. Most desktops grant that to the logged-in user automatically. If yours does not, this udev rule does it:

```
# /etc/udev/rules.d/70-logitech-hidraw.rules
KERNEL=="hidraw*", ATTRS{idVendor}=="046d", TAG+="uaccess"
```

Turn it off under Advanced > Wireless device batteries if you do not need it.

## Will it work on my computer?

It needs the **Cinnamon** desktop, which is the main edition of Linux Mint. Tested on Linux Mint 22.3 with Cinnamon 6.6. Other distros running Cinnamon (LMDE, Ubuntu Cinnamon, Fedora Cinnamon) should be fine, but they are untested.

It does **not** work on Linux Mint Xfce or MATE, or on GNOME or KDE Plasma. Not sure which you have? Run `echo $XDG_CURRENT_DESKTOP`. You want `X-Cinnamon`.

It also uses:

- `python3` for the settings page, the Logitech battery reader and the Claude Code scripts
- `curl` or `wget`, only for the weather widget
- `nvidia-smi`, only for NVIDIA GPU figures

## Privacy

Nothing leaves your computer except requests to [Open-Meteo](https://open-meteo.com/) (no key, no account): the city you type in the location search, and the weather for the place you picked while the widget is on. The suggested city comes from your time zone setting, without going online. Custom commands run exactly what you type.
