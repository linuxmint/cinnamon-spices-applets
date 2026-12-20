# YASM — Yet Another System Monitor

A compact Cinnamon panel applet that displays live system metrics with sparkline history graphs.

## Metrics

- **Uptime** — system uptime + load average (click to open `top`)
- **CPU** — usage % + package temperature, with threshold colouring
- **Battery** — charge %, charge/discharge rate in watts, with AC/battery icon swap
- **Memory** — used % + total GB
- **Disk** — used % per mount + read/write throughput
- **Network** — TX/RX rates per interface
- **Fan** — RPM for detected fans
- **GPU** — utilisation %, temperature, VRAM, clock, power draw

Each tile shows a sparkline history graph on hover.

### Single-tile mode

For narrow or crowded panels, YASM can collapse to a single tile. Hover reveals a floating vertical strip containing every enabled monitor (each with its own tooltip); click the collapsed tile to pin the strip open, click outside or press `Esc` to close. The collapsed tile can mirror any enabled monitor, or (via **Custom**) show a user-provided emoji / text or the YASM icon. Configurable in general settings.

## How it works

YASM reads system metrics directly from Linux virtual filesystems (`/proc`, `/sys`) on each polling cycle — no background daemon or service required. Virtual filesystem reads are effectively free: the kernel generates them on demand from in-memory data structures, so there is no disk I/O involved.

### Data sources

| Metric | Source | Notes |
|--------|--------|-------|
| CPU usage | `/proc/stat` | Delta between two reads gives per-core usr/sys/iowait % |
| CPU temperature | `/sys/class/hwmon/*/temp*_input` | Auto-discovers `coretemp` / `k10temp` / `zenpower` chips |
| CPU power | `/sys/class/powercap/intel-rapl:0/energy_uj` | Intel RAPL; requires elevated permissions (see settings) |
| Memory | `/proc/meminfo` | |
| Disk space | `df` (async subprocess) | Runs at most once per 60 s |
| Disk I/O | `/proc/diskstats` | Delta-based throughput calculation |
| Network | `/proc/net/dev` | Delta-based TX/RX rate per interface |
| Battery | `/sys/class/power_supply/*/` | Charge %, voltage, current, status |
| Fan | `/sys/class/hwmon/*/fan*_input` | Auto-discovers fan-capable hwmon chips |
| GPU | `nvidia-smi` (NVIDIA) or sysfs/hwmon (AMD, Intel) | See GPU section below |
| Top processes | `/proc/[pid]/stat` | Sampled every 5 s in small slices on idle callbacks; sorted by CPU delta |

### Why no daemon?

A monitoring daemon would add a persistent process, IPC overhead, and a service to manage — all unnecessary when the data sources are already zero-cost kernel interfaces. YASM runs entirely inside the Cinnamon applet lifecycle: it starts when the applet loads and stops when it's removed. No daemons, no sockets, no root privileges (except optional RAPL).

### GPU metrics

Each vendor uses its cheapest source. No GPU polling needs root.

| Vendor | Source | Data |
|--------|--------|------|
| NVIDIA | `nvidia-smi` query (one async call, only while the GPU is awake) | usage %, VRAM, temperature, power, clock, name |
| AMD | sysfs + hwmon (`gpu_busy_percent`, `mem_info_vram_*`, `temp1_input`, `power1_average`/`power1_input`, `freq1_input`) | usage %, VRAM, temperature, power, clock |
| Intel | sysfs (`gt_act_freq_mhz` / `gt_max_freq_mhz`); hwmon (`temp1_input`, `energy1_input`) when the driver exposes it (Arc) | actual clock as % of max, plus temperature and power on supporting GPUs |

Notes:
- The kernel has no usage counter for Intel GPUs that works without privileges, so Intel "usage" is the actual GT clock as a percentage of its maximum. It is an approximation.
- Every hwmon read is optional: if a file is missing, that value is simply not shown.
- A runtime-suspended NVIDIA GPU is reported as *susp.* and is not queried, so YASM never wakes it.

### Showing the integrated GPU in the tile

On systems with both a dedicated and an integrated GPU, the tile shows only the dedicated GPU by default. Enable **Show integrated GPU in tile** in the GPU settings to show both:

`d: 12% - 54°C | i: 32%`

- The integrated GPU shows usage only (its temperature is the CPU package temperature, already shown in the CPU tile). Usage is derived from the actual GPU clock as a percentage of its maximum; if that is unavailable, the integrated part is hidden.
- **Use custom labels** lets you replace `d` and `i` with your own text (up to 6 characters; the colon is added automatically). Blank fields keep the defaults.
- On systems with only one GPU these options have no effect.
- If several dedicated GPUs are present, only the first is shown in the tile; all are listed in the tooltip.

### Polling cycle

The refresh interval (default: **5 seconds**, configurable 3–30 s in settings) drives the main loop. Not all metrics are read every tick — heavier or slower-changing data is rate-limited:

| Data | Read frequency |
|------|---------------|
| CPU, network, disk I/O | Every tick |
| GPU (nvidia-smi / sysfs) | Every tick |
| Top processes | Every 5 s |
| Memory, fan, battery log | Every 15 s |
| Disk space (df) | Every 60 s |

**Disabled tiles stop their expensive work.** Toggling a tile off in settings takes effect on the next tick (no restart). The costly reads that only that tile needs are skipped; cheap `/proc` and `/sys` reads always run. Re-enabling leaves a gap in that tile's history.

| Tile off | Skipped |
|----------|---------|
| Battery | Battery read (embedded controller) and battery log writes |
| CPU | CPU temperature (hwmon) reads and the top-processes scan (only feeds the CPU tooltip) |
| Disk | `df` spawn |
| Fan | Fan (hwmon) reads |
| GPU | All GPU reads (sysfs, hwmon, `nvidia-smi` spawn); the battery tooltip's usage breakdown shows *GPU: off* and leaves GPU out of the total |

The per-data numbers in the table are **minimums**, not fixed cadences. Each tick checks whether enough time has elapsed since the last read; if the main loop ticks slower than the minimum, the data refreshes at the main-loop cadence. For example, setting refresh-interval to 30 s makes memory refresh every 30 s (not 15 s), and `df` fires on alternate ticks (every 30–60 s depending on timing).

**Trade-off at longer intervals:** CPU %, network, and disk I/O are deltas averaged over the interval window — a 30 s refresh gives blockier sparklines and smooths over momentary spikes. CPU and GPU temperature notifications only fire after **2 consecutive polls** at or above the alert threshold (a single spike is ignored; a poll below the threshold resets the count), then at most once per 30 s. At the default 5 s interval that is ~5–10 s of sustained heat; at 30 s it is ~30–60 s.

**Why 3 s is the floor:** below that, the applet's own subprocess spawns (nvidia-smi, df) and UI repaints start to show up in the very CPU and I/O metrics it's measuring — the observer affects the observed. **Why 5 s is the default:** compromise between graph precision (short enough to catch meaningful spikes) and overhead (long enough that YASM's own cost is lost in the noise). Push it to 15–30 s on laptops if you want to minimise wakeups and save battery.

### Pausing

**Pause polling** is a master off switch: right-click the applet and toggle it in the menu, or use the toggle on the General settings tab (both are the same setting, so the choice survives a Cinnamon restart). While paused:

- All polling stops: no timers, no process scan, no subprocesses, no file reads.
- One ⏸ tile (with the text *paused* unless icon-only mode is active) replaces all tiles, whatever the layout. It has no tooltip and clicking it does nothing.
- In single-tile mode the strip cannot be opened.
- Resuming repaints the tiles right away. Sparklines and the battery log keep a gap for the paused period, and the first rates after resuming are not averaged over it.

### Battery log

YASM writes a local battery log to `~/.local/share/yasm/battery-log.jsonl` — one JSON line every 15 seconds recording timestamp, charge %, and power draw (watts). The log is automatically pruned to the last 6 hours on startup. This powers the battery sparkline tooltips that show charge/discharge trends over time.

No other data is written to disk.

## Requirements

- Cinnamon 6.0+
- `nvidia-smi` (optional, for NVIDIA GPU metrics; ships with the proprietary NVIDIA driver)
- Intel RAPL access (optional, for accurate CPU power on AC): run *Enable RAPL* from applet settings

## Installation

Install via **System Settings → Applets**, or manually:

```bash
cp -r files/yasm@sniemetz ~/.local/share/cinnamon/applets/
```

Then add *YASM* to your panel via right-click → *Add applets to panel*.
