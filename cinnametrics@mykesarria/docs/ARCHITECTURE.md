# Architecture

How CinnaMetrics 0.9.1 works and the rules a change must keep. Hardware sources
and their known limits are in [COMPATIBILITY.md](COMPATIBILITY.md).

## Overview

```text
FileReader (GIO) -> providers -> SensorManager -> SamplingLoop -> MetricsSnapshot
                                                                       |
                    +--------------------------------------------------+
                    |-> MetricRegistry -> AlertEvaluator
                    |-> PanelView and tooltip (panel layout)
                    `-> MetricsMenu (popup)
```

| Path | Contents |
| --- | --- |
| `src/applet.ts` | Cinnamon entry point: settings, migrations, lifecycle |
| `src/system/` | `FileReader`, the GIO implementation of `SystemReader` |
| `src/providers/` | One provider per subsystem: CPU, memory, network, storage, hwmon, GPU, battery, powercap |
| `src/parsers/` | Pure functions that parse kernel text |
| `src/core/` | Shared types, sampling loop, sensor manager, alert evaluation |
| `src/metrics/` | `MetricRegistry`: readings the user can select |
| `src/panel/` | Panel layout format, defaults and migrations |
| `src/ui/` | Panel, popup, formatting, icons, translations |
| `files/cinnametrics@mykesarria/panel-editor.py` | GTK organizer, loaded by Cinnamon Settings only |

Parsers and providers do not use Cinnamon or GObject APIs. Providers receive a
`SystemReader`, so tests run them against simulated files. The TypeScript files
are compiled, in the order listed in `tsconfig.json`, to one unminified
`applet.js`. Native GObject and Cinnamon APIs are only partially typed.

## Reading the system

`FileReader` is the only code that reads files or starts a process.

- Every operation is asynchronous and cancellable. At most 12 run at once; the
  others wait in a queue and are not dropped. Identical pending requests share one
  operation.
- The deadline is 2.5 s counted in main-loop ticks, not elapsed time, so a freeze
  of Cinnamon itself does not count against a read that has already finished. A
  file that misses it is not tried again for 60 s.
- A missing or unreadable file gives `null`, which is shown as unavailable and
  never as zero.
- The only external program is `nvidia-smi`. It is optional, used only when an
  NVIDIA card is present and awake, started with an argument array and no shell,
  and killed on timeout or applet removal. If it cannot be started, the next
  attempt is an hour later.

A provider failure is isolated: its part of the snapshot becomes empty and the
others continue. Errors are logged at most once a minute.

## Sampling

`SamplingLoop` never has more than one sample in flight and schedules the next one
only after the current one ends. After a sample longer than the interval it waits a
full interval instead of catching up. Sampling waits while Overview or Expo is
animating, for at most 3 s in case the animation flag gets stuck.

The first sample is followed by a second one shortly afterwards, because usage and
rates are differences between two readings. `sampleSoon()` brings the next sample
forward when the popup opens or a source changes. It never adds a sample and keeps
at least 1 s between starts, since usage measured over less time is mostly noise.

CPU frequencies are read before every other provider: the burst of parallel reads
raises the very clocks being measured.

### Readings that are not on screen

`SensorManager.sample()` receives what is visible (`SampleDemand`): the enabled
panel readings, or everything while the popup is open. Hidden hwmon sensors, GPU,
battery and CPU frequencies reuse their last reading for up to 25 s. They stay in the
snapshot, so rows, the organizer catalog and alerts keep working. Reused hwmon and GPU
readings are marked `reused`, so that `AlertEvaluator` keeps the time of the real
reading. CPU usage, memory, network, disk and powercap counters are always read.

The battery is read from separate sysfs files on purpose. On a Dell Latitude 3440
its `uevent` file took about 25 ms, because the firmware is asked for every
property; the separate files took about 0.2 ms each.

### Running totals

Network, disk, powercap and Intel idle values are running totals, and a rate is
their difference divided by the time between readings. `readCounter()` returns a
total with the moment it was read. If the wait exceeds 0.1 s that moment is too
uncertain, and the total is read again, up to three attempts. A total that goes
backwards starts a new baseline instead of producing a negative or false rate;
powercap also recognizes a real counter wraparound and ignores gaps over 30 s, such as
a suspend.

## Sources and identity

`HardwareDiscovery.ts` picks the first plausible value from an ordered list of
sources and records its quality: `direct`, `derived` or `fallback`. Discovery
follows what the kernel exposes, not a table of models. Vendor IDs only select which
files to try. A device without readings is still listed.

Saved panel rows refer to hardware, so IDs avoid names that change between boots:

- hwmon: chip, physical device path and channel, not `hwmonN`;
- GPU: vendor and full PCI address, not `cardN`;
- disks: `/dev/disk/by-id` alias, device-mapper UUID, then sysfs path;
- wireless mice and keyboards: serial number, when the kernel provides it.

When a better ID is found for a saved one, `MetricRegistry.migrationTarget()`
supplies the replacement. For disks, the kernel's `diskseq` separates a new device
from an earlier one that used the same name, so counters are not inherited.

Discovered topology is cached for 30 to 300 s, depending on the subsystem, and
cleared by "rescan sensors". A GPU in runtime suspend is not read, because reading
would wake it: it keeps its name and rows and is shown as suspended.

## Metrics and panel layout

`MetricRegistry` turns a snapshot into definitions with an ID, names, group, icon,
value kind and a resolver. Definitions are rebuilt only when the hardware or its
capabilities change, not when values change. The panel, tooltip, popup and organizer
all use these definitions, so a reading behaves the same everywhere.

`panel-layout` is an ordered list of up to 64 rows. Each has an ID and optional
name, icon source, format and precision. A row whose hardware is missing is kept and
shown as unavailable, so unplugging a device does not lose its settings. Precision
`-1` inherits the global profile; 0 to 3 is an explicit choice. Precision only
affects presentation.

The network interface in automatic mode follows the default route with the lowest
metric. The default CPU temperature is the average of the per-core sensors, or of the
other recognized CPU sensors when there are none.

## Panel

`PanelView` keeps its actors between samples and only changes their text, icon and
style. Cells are created, removed or reordered only when the layout changes. An
orientation change switches the same actors between horizontal and vertical boxes.
Vertical panels shorten the displayed text; the tooltip and accessible names keep
the full value.

Cinnamon hides a panel tooltip when its applet is resized, which any new value can
cause. The applet restores a tooltip that was already visible while the pointer is
still over it.

`IconService` owns the single icon-theme listener and caches icons. When an icon is
missing, the panel shows the name of the reading instead.

## Popup

1. A sample never creates or removes rows and never opens or closes a menu. It
   updates values, and only while the popup is open.
2. `toggle()` calls `reconcile()` before opening. That is where new hardware gets
   rows and removed hardware loses them.
3. Cinnamon's own menu manager handles Escape, outside clicks, focus and closing.
4. Opening a group closes the other open groups, except its ancestors.

## Alerts

`AlertEvaluator` has no actors. For each metric it keeps the last real value, the
severity and the time of the last pulse, and returns `{ severity, spike }`.

- Severity applies to CPU, RAM and storage usage, temperatures, and a battery that
  is discharging. High GPU load, throughput or clocks are normal work and are not
  colored. A hardware alarm is always critical.
- Temperature limits come from the sensor's `max` and `crit` when available.
  Hysteresis prevents flicker when a value goes back down.
- A spike is an abrupt rise, or a hardware alarm starting, between two real readings
  within a limited gap. It respects a cooldown and is not repeated while the metric is
  already critical.

In the panel, icon and value share the severity color. A spike turns both red for up
to one second and then the severity color returns. The popup shows severity only,
without pulses. Pulses are off when animations are disabled in the system.

## Settings

Three `generic` settings are internal, but "Reset to defaults" and "Import" replace
them too, so `onSettingsChanged()` repairs them. Other change callbacks do not write
back to the setting that changed.

- `panel-layout-version` controls layout migrations;
- `metric-catalog` lists the readings offered by the organizer;
- `saved-choices` keeps choices that Cinnamon discards when an updated schema is
  loaded: detected sensors and interfaces and, up to Cinnamon 6.6, spin buttons at
  their limits.

In the settings page the organizer is a single row with a button that opens it in its
own window, which avoids nested scrolling. The organizer uses the settings handler of the
instance being configured and never writes settings files itself.

## Translations

English source strings are the gettext message IDs, and the applet UUID is the
domain. The applet reads catalogs from the user locale directory, where Cinnamon
installs them, and never writes them. `scripts/i18n.py` checks the catalogs. See
[TRANSLATING.md](TRANSLATING.md).

## Removal

`on_applet_removed_from_panel()` runs once, in this order: stop the loop; disconnect
the Overview, Expo and tooltip signals; reset alerts; cancel pending reads and
processes; dispose of the icon service; close and destroy the popup, inner menus
first; destroy the panel; finalize the settings. Late callbacks find the applet
disposed and do nothing.
