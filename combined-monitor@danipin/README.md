<div align="center">

<img src="docs/banner.svg" alt="Combined Monitor: CPU, temperature, RAM, swap, network, disk and GPU in one compact panel applet" width="100%">

<img src="docs/t-cinnamon.svg" alt="Cinnamon 5.6 and later" height="28">&nbsp;
<img src="docs/t-async.svg" alt="Non-blocking reads" height="28">&nbsp;
<img src="docs/t-eased.svg" alt="Eased motion" height="28">&nbsp;
<img src="docs/t-themes.svg" alt="Light and dark themes" height="28">

**A compact system monitor for the Cinnamon panel.** CPU, temperature, RAM and swap, and now network,
disk and GPU, as text with optional small graphs, and a menu with the recent history of everything.

</div>

<img src="docs/h-panel.svg" alt="Graphs in the panel" width="100%">

Each value can have a small **level bar** or a **history graph** next to it. Bars glide to every new
reading and graphs slide along, with an ease-out curve instead of jumping once a second. They take the
value's threshold colour, or the theme's text colour.

<img src="docs/panel.webp" alt="The panel: numbers only, then a level bar after each value, then a history graph after each value, while the CPU gets busy" width="100%">

Numbers only is still the default, so the panel looks exactly as before until you choose otherwise in
**Graphs & Details**.

<img src="docs/h-details.svg" alt="Everything in one menu" width="100%">

<table><tr>
<td width="46%" valign="top"><img src="docs/details.webp" alt="Resting the pointer on the applet opens the menu; the CPU graph and the per-core bars rise while a test load runs; the menu closes when the pointer leaves" width="100%"></td>
<td valign="top">

Click the applet and the top of the menu shows:

**CPU**: history graph, a bar for every core, the load average.

**RAM** and **SWAP**: history, used of total.

**TEMP**: the CPU temperature.

**NET**: download (filled) and upload, over all real network interfaces.

**DISK**: read (filled) and write, over all disks.

**GPU**: load, video memory, and the temperature for NVIDIA.

Optionally the menu opens when the pointer **rests on the applet** and closes when it leaves. A click keeps
it open. The separator, symbol and profile menus are below, as before.

Pointing at the applet also shows all values in a **tooltip**.

</td>
</tr></table>

<img src="docs/h-features.svg" alt="What you get" width="100%">

<table>
<tr>
<td width="33%" valign="top"><img src="docs/i-chart.svg" width="52" alt=""><br><b>History graphs</b><br>In the panel (width of your choice) and in the menu (30 to 600 updates).</td>
<td width="33%" valign="top"><img src="docs/i-bars.svg" width="52" alt=""><br><b>Every core</b><br>One bar per core in the menu, gliding to each new value.</td>
<td width="33%" valign="top"><img src="docs/i-net.svg" width="52" alt=""><br><b>Network</b><br>Down and up, down only, up only or total. Loopback, bridges, VPN tunnels and containers are not counted twice.</td>
</tr>
<tr>
<td valign="top"><img src="docs/i-disk.svg" width="52" alt=""><br><b>Disk</b><br>Read and write, or total, over whole disks (partitions are not counted twice).</td>
<td valign="top"><img src="docs/i-gpu.svg" width="52" alt=""><br><b>GPU</b><br>From the kernel driver (AMD, some Intel) or from <code>nvidia-smi</code> if it is installed. Thresholds and colours like CPU.</td>
<td valign="top"><img src="docs/i-pointer.svg" width="52" alt=""><br><b>Hover or click</b><br>Details on click, optionally on hover. Tooltip with every value.</td>
</tr>
<tr>
<td valign="top"><img src="docs/i-leaf.svg" width="52" alt=""><br><b>Light</b><br>Files are read without blocking Cinnamon. No frames are drawn when nothing moves.</td>
<td valign="top"><img src="docs/i-sliders.svg" width="52" alt=""><br><b>Your settings stay</b><br>All earlier settings, colours, profiles and the order of metrics work as before.</td>
<td valign="top"><img src="docs/i-temp.svg" width="52" alt=""><br><b>Temperature</b><br>Read only while it is shown in the panel or the menu is open.</td>
</tr>
</table>

<img src="docs/h-light.svg" alt="Light on your system" width="100%">

Measured in a test session on a 16-thread laptop (AMD), with the applet's default settings:

| | Main-thread time per update | Cinnamon CPU |
| --- | --- | --- |
| Before | 46 ms (blocking) | 1.3 % |
| Now | under 1 ms; files are read in the background | 1.0 % |

Most of the old cost was the temperature sensor search, which ran every second even with the temperature
hidden. It now runs only while the temperature is shown in the panel or the menu is open. (Making that
search itself cheaper is a separate change: see
[#9343](https://github.com/linuxmint/cinnamon-spices-applets/pull/9343).)

The eased movement draws frames only while something on screen moves: about 14 frames per second for the
panel graphs, 60 while the menu is open. Switch **Smooth, eased movement** off and bars and graphs move once
per update. `nvidia-smi` is a separate program: it runs at most every 2 seconds, only while the GPU is shown,
and it wakes a sleeping NVIDIA GPU, so **Automatic** prefers the kernel driver when there is one.

<img src="docs/h-settings.svg" alt="Settings" width="100%">

<table><tr>
<td width="50%" valign="top"><img src="docs/settings.webp" alt="Graphs & Details settings: what to draw next to each value, graph width, eased movement and its length, details in the menu, opening on hover, history length, tooltip" width="100%"></td>
<td width="50%" valign="top"><img src="docs/settings-metrics.webp" alt="Network, Disk, GPU settings: show, label, symbol, display mode, GPU source" width="100%"></td>
</tr></table>

Two new pages: **Graphs & Details** and **Network, Disk, GPU**. Each metric has a position from 1 to 7 under
**General**; choosing a position that is taken swaps the two, as before. The update interval now takes effect
at once.

<img src="docs/h-usage.svg" alt="Usage" width="100%">

* **Left-click**: details, then the **Separator**, **Symbols** and **Profile Management** menus,
  **System Monitor** and **Restart Cinnamon**.
* **Pointer on the applet**: tooltip with every value (and the menu, if **Open the details when the pointer
  rests on the applet** is on).
* **Profiles**: save and load three complete configurations. A profile no longer contains the other profile
  slots, so loading one cannot bring back old copies of the others.

<img src="docs/h-temp.svg" alt="Temperature not shown?" width="100%">

The temperature is read from the kernel's sensors (`/sys/class/hwmon`, `/sys/class/thermal`). If it does not
appear, the sensor modules may need to be loaded first:

```bash
sudo apt install lm-sensors
sudo sensors-detect
sensors
```

If `sensors` lists a CPU temperature, the applet can read it too.
