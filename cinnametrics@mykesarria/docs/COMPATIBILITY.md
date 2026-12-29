# Hardware compatibility model — CinnaMetrics 0.9.1

CinnaMetrics does not ship hardware drivers. It consumes telemetry exposed by the running Linux kernel/driver stack and ranks sources by semantics rather than by device model.

## Confidence levels

- **direct** — the driver/kernel exports the metric itself (for example `gpu_busy_percent`, `cpuinfo_cur_freq`, `temp1_input`).
- **derived** — CinnaMetrics computes a metric from a standard counter (for example Intel GT activity from RC6/idle residency deltas, power from `energy_uj` deltas).
- **fallback** — a compatible but less exact representation is used because the preferred source is absent (for example `scaling_cur_freq` or `/proc/cpuinfo` for CPU frequency).

A missing capability is represented as unavailable. It is never silently converted to zero.

## Compatibility matrix

| Subsystem | Preferred Linux sources | Alternative/fallback sources | Notes |
| --- | --- | --- | --- |
| CPU usage | `/proc/stat` | — | aggregate and logical CPUs; counter resets warm up again |
| CPU frequency | `cpufreq/cpuinfo_cur_freq`, `cpuinfo_avg_freq` | `scaling_cur_freq`, `/proc/cpuinfo` | requested P-state is not presented internally as equivalent to a hardware current-frequency source |
| CPU load/uptime | `/proc/loadavg`, `/proc/uptime` | — | architecture independent |
| CPU power | `/sys/class/powercap/**/energy_uj` | hwmon power channels | powercap power is derived from energy delta/time |
| RAM/swap | `/proc/meminfo` (`MemAvailable`) | documented legacy availability estimate | legacy estimate is explicitly marked internally |
| Generic sensors | `/sys/class/hwmon/hwmon*` | `hwmon*/device` | temperature, fan, voltage, current, power, energy, frequency, humidity; class view wins duplicates |
| AMD GPU/APU | DRM sysfs `gpu_busy_percent`, `mem_busy_percent`, VRAM/GTT, DPM + hwmon | generic DRM presence | APUs can use GTT when no dedicated VRAM counters exist |
| Intel i915 | dynamic `cardN/gt/gt*/rps_*`, RC6 | legacy root GT paths | RC6 activity is derived active-time, not shader occupancy |
| Intel Xe | dynamic `tile*/gt*/freq0`, `gtidle` | generic DRM presence | supports multiple tiles/GTs when exported |
| NVIDIA proprietary | `nvidia-smi` correlated by PCI | DRM/hwmon capabilities | optional subprocess, no shell; applet remains functional when command is missing |
| Battery | `/sys/class/power_supply/BAT*` energy/power fields | charge + voltage/current conversion | absent batteries are skipped; direct time estimates preferred |
| Filesystem capacity | Gio filesystem info | — | independent of external `df` |
| Block I/O | `/proc/diskstats` | sysfs block topology for correlation | 512-byte sector semantics; parent busy-time can only fill utilization, never child throughput |
| Block topology | `/sys/dev/block`, `/sys/class/block` | `/dev/*` source and name heuristics | supports device-mapper-friendly names; complex stacked/multi-device setups may still need additional backend logic |
| Network throughput | `/proc/net/dev` | — | resets/recreated ifindex warm up again |
| Link speed | `/sys/class/net/*/speed` | — | only when the driver exposes it |
| Wi-Fi signal | `/proc/net/wireless` | — | dBm + normalized quality when available |

## Identity and renumbering

The applet avoids treating transient enumeration names as hardware identity where a more stable kernel identity exists:

- hwmon sensor IDs use chip + physical device path + channel rather than `hwmonN`;
- GPU IDs use vendor + PCI function when available rather than only `cardN`;
- block topology is resolved by major:minor through `/sys/dev/block` before name heuristics;
- logical CPU IDs intentionally follow the kernel's logical CPU numbering.

Storage now prefers privacy-neutral aliases already exposed by `/dev/disk/by-id` (without collecting their values in diagnostics), device-mapper UUIDs when applicable, and finally stable sysfs topology before falling back to a transient kernel name. Existing panel rows based on `sda`/`nvme0n1` are migrated when the currently discovered topology provides an unambiguous target. GPU identities preserve the complete PCI domain/function (`dddd:bb:dd.f`).

No Linux ABI provides a perfect privacy-neutral immutable identity for every possible device class. If the system exposes none of the preferred identities, CinnaMetrics falls back conservatively and keeps the metric unavailable rather than inventing an association.

## Known precision limits

- Intel RC6/Xe idle-residency activity is a derived GT active-time percentage, not execution-unit occupancy.
- `scaling_cur_freq` can represent a requested/last P-state rather than actual hardware frequency depending on driver.
- battery Wh derived from charge (Ah) uses the nominal voltage (`voltage_min_design`), or the present voltage when the battery does not report it, and is therefore an estimate; native `energy_*` is preferred.
- block I/O latency is the kernel-reported accumulated request time divided by completed operations over the sample window; it is not application end-to-end latency.
- fan percentage from raw PWM (`0..255`) is PWM duty, not necessarily physical RPM percentage.
- filesystem capacity and block-device I/O describe different layers and are intentionally kept separate.

## Expanding support

A new driver should normally be integrated by adding another candidate source/backend that returns the existing normalized metric shape. Product/model branches should be avoided unless the kernel ABI itself is hardware-specific. Every real-world incompatibility should become a fixture/regression test before the compatibility rule is generalized.

## Pre-soak compatibility notes (v0.8.7)

- Linux `diskseq` is used as a block-device incarnation signal when available. If a name/major:minor is reused after USB hotplug, aliases and I/O baselines are refreshed instead of being inherited from the removed device.
- Automatic network selection follows the kernel default-route metric. `/proc/net/wireless` link quality is a legacy driver-dependent scale and is exposed as an **estimate**; dBm remains the more directly comparable signal reading.
- Optional NVIDIA telemetry runs without a shell. A timed-out `nvidia-smi` is force-terminated so a broken helper cannot survive repeated samples.
- Charge-family batteries prefer `voltage_min_design` for nominal full/design Wh conversion.
- Powercap samples separated by more than 30 seconds do not produce a delta, preventing suspend/resume from being interpreted as continuous power measurement.
- Intel RC6 residency yields **non-idle activity**, not engine/shader utilization; CinnaMetrics labels this provenance explicitly.
- Raw hwmon voltage follows the Linux sysfs ABI. Some boards require libsensors userspace scaling, so a value can legitimately differ from the post-processed `sensors` output; no board-specific factor is fabricated by the applet.


## Vertical panels

CinnaMetrics supports Cinnamon top/bottom and left/right panels. Horizontal panels use the full metric string; vertical panels stack metric cells and abbreviate display-only unit names to fit narrow widths. The underlying readings, configured precision, tooltip, accessibility text and popup are unchanged. Runtime orientation changes do not restart providers or rebuild metric topology.

## Linux Mint 27 / Cinnamon 6.8 (Wayland and X11)

- Tested on Linux Mint 27 (Adrien, Ubuntu 26.04 base) with Cinnamon 6.8.4 (Wayland session), CJS 140.3, Muffin 6.8.6, Python 3.14.4 and Linux kernel 7.0.
- Version 0.9.0 tested on Linux Mint 27 with Cinnamon 6.8.7 on Intel hardware, in both the X11 and the Wayland session, including suspend/resume.
- Version 0.9.1 tested on Linux Mint 27 with Cinnamon 6.8.7 (X11) on an AMD A10-9700 with Radeon R7 graphics (amdgpu): readings compared with the kernel at idle and under CPU and GPU load.
- System icon theme resolution includes XApp Symbolic Icon (`xsi-*-symbolic`) fallbacks so `Mint-Y` / `Mint-Y-Dark` / `Adwaita` resolve hardware icons alongside standard themes.
- Applet translations are read from Cinnamon's user locale directory (`~/.local/share/locale`), where Cinnamon installs them; without a catalog there the applet shows English. Nothing is written at startup.
- Sampling defers during Cinnamon `Overview` and `Expo` transition animations to avoid compositor frame hitches.
