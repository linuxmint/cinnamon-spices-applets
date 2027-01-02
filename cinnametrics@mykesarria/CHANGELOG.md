# 0.9.1 - Popup alignment (2026-12-29)

### Fixed
- Popup: the arrow of an expanded or collapsed group could stop slightly tilted, mostly on a busy system. Cinnamon turns it by the height of its animation and never sets the final angle.
- Popup: read-only values, such as the network interface or the graphics driver, ended further right than the clickable ones. All values now share one right edge.

# 0.9.0 - Accuracy audit and multi-hardware validation (2026-12-21)

### Fixed (audit)
- AMD graphics cards: the fan was listed as "Disabled" among the hardware sensors while under automatic control, the default. amdgpu uses that attribute for the control mode, not for turning the sensor off.
- Alerts: a GPU temperature or the average CPU temperature that rose slowly while off screen no longer pulses as a sudden rise when it is shown.
- Tooltip: the name of the total RAM reading is translated. Organizer: translations can place the reading name anywhere in the edit window title.
- Organizer: dragging a row, or ticking several quickly, could crash the whole settings window (GTK was still using the row while the list was rebuilt). Changes are now applied right after GTK finishes.
- Organizer: a damaged panel layout or catalog (hand-edited or badly imported settings) no longer prevents the settings window from opening, so "Restore defaults" stays reachable. It is cleaned with the same rules as the panel.
- Organizer search: "battery", "gpu", "disk" or "memory" find the readings of that group even when their names only carry the device model, with words in any order. Enter adds the reading matching what was typed, Escape closes the dialog, and an empty result says so.
- Organizer: Enter in "Custom name" saves, and a first custom name selects "Show name" when names are hidden globally; before, the new name was saved but never appeared in the panel.
- Settings: the panel icon size field looked empty at its default. It is now a list with "Automatic" and fixed sizes; a size chosen before the update is kept.
- A reading no longer disappears for a minute after Cinnamon itself freezes for a few seconds (theme change, slow machine, resume). The read had finished, but its deadline expired during the freeze and the file was set aside as unresponsive; seen as CPU "N/A" on Mint 27.
- Cinnamon Spices pattern scanner: no synchronous PATH search before running the optional `nvidia-smi` helper, no `has_icon()` and no file check for the bundled icons.
- Translations are read only from the user locale directory, where Cinnamon installs them; a manual copy of the applet needs `tools/install-translations.sh`.
- Network, disk, package power and Intel GPU readings stay correct when Cinnamon freezes in the middle of a reading. The moment the kernel answered was unknown by the length of the freeze, so one reading came out too low and the next too high; such a counter is now read again.
- Vertical panels: an idle network or disk rate reads "0B" instead of "0.0B".
- Panel icons are never larger than the panel, so a thin vertical panel no longer cuts them off.
- The chosen temperature sensor and network interface (and, up to Cinnamon 6.6, values at their limits such as a 10 s interval) no longer return to the default after an applet update.
- Settings: after "Reset to defaults" the panel layout customized next was lost at the following start, and the organizer could be left without its list of readings. Importing settings from an older layout version now migrates them at once.
- Battery: on packs that report charge instead of energy, the remaining energy used the momentary voltage and the total the nominal one, so from about 88% up a charging battery "held" more than its total and the time to full read 0. All three energies now use the nominal voltage, as UPower does, and times come from charge and current.
- Popup: with "Click readings to show/hide them" off, and always on read-only rows such as the network interface, readings looked disabled. They keep the normal text color, and screen readers no longer announce them as clickable.
- Popup: with icons hidden, section and group titles stayed indented by the width of the missing icon; they now align with the readings.
- Frequencies and energies that round up to the next unit use it ("1.00 GHz" instead of "1000 MHz").
- CPU power: packages exposed twice by the kernel (nested powercap zones, `intel-rapl-mmio`) are counted once instead of doubling the reported power.
- GPU: hwmon sensors of a runtime-suspended GPU are no longer read, which used to wake it on hybrid-graphics laptops.
- Storage: a mount point with a non-UTF-8 name no longer hides every filesystem; when two filesystems are mounted on the same path the visible (last) one is reported; btrfs on LUKS/LVM shows its mount point in the device title.
- Alerts: choosing another temperature sensor no longer raises a false sudden-rise pulse.
- Sampling: readings no longer stop for good if a Cinnamon Overview/Expo animation flag gets stuck.
- Battery: wireless mice and keyboards keep their identity, and their place in the panel, after reconnecting.
- Changing the network interface or temperature sensor shows the new reading at once instead of after the next interval.
- Organizer: IOPS readings offer the "Number" format, as the applet already did.
- Power, voltage and current no longer print "-0.0".
- A different disk that reuses a kernel name such as `sda` no longer inherits the previous disk's popup rows; latency rows stay listed while a disk is idle.
- Storage: unlocked encrypted volumes and other device-mapper devices have readable names in the popup and organizer: "BACKUP (dm-0)" instead of "dm-0" and "luks-<uuid>", "vg-root (dm-1)" for LVM, and "Encrypted volume (dm-0)" while not mounted.
- GPU names: cards show their commercial name from the system's hardware database (udev), such as "NVIDIA GeForce 210", "AMD Radeon R7 Graphics" or "Intel UHD Graphics", for any vendor and without waking a sleeping GPU. The name reported by the NVIDIA driver still wins, two identical cards keep their card number, and "AMD card0" remains the fallback when the system has no name.
- Sensors: the `fam15h_power` channel is hidden when it reports an impossible package power (under 1% of the TDP, seen on an AMD A10-9700: 0.25 W at full load).
- CPU frequency: the applet measured its own boost. Its burst of parallel reads ramped the cores before their clocks were read (3.6 GHz shown on an AMD A10-9700 idling at 1.4 GHz; about twice the real average on an Intel laptop). Frequencies are now read first, before every other provider.
- Storage: block devices without media (size 0: an ejected pendrive, an empty card-reader slot) are no longer listed as devices; they come back when media is inserted.
- Network: interface states ("Up", "Down", "Dormant"...) and battery states ("Charging", "Full"...) were never extracted for translation and always showed in English; the i18n extractor now reads those status maps and pt_BR translates them. "Wi-Fi signal" is capitalized in pt_BR ("Sinal Wi-Fi").
- Wi-Fi: a WEXT signal level of 0 (no measurement) is no longer shown as "0 dBm", and its 0 quality as "0%"; both read unavailable.
- Network: the "Selected network" Wi-Fi signal and link speed metrics stay registered while any interface supports them. A pinned Wi-Fi signal keeps its icon and reads unavailable when the route moves to Ethernet or Wi-Fi is off, instead of turning into a "missing sensor" cell.
- Storage alerts: read-only and image filesystems (an install pendrive's iso9660, udf, squashfs, erofs, cramfs, or any mount with the `ro` option) are always "100% used" by design and no longer raise a critical full-disk alert. They still show their real usage in the popup.
- Vertical panels: values no longer overflow narrow panels. Rates drop "/s" (the arrow already means per second) and keep at most three digits ("12.1K/s" → "12K", "1.63K/s" → "1.6K"), so every default metric fits a 32px panel at full size; on narrower panels a value that still does not fit shrinks its font (down to 0.6em). Full values stay in the tooltip and popup.
- Organizer: confirmations name their action instead of a generic "OK" ("Remove" in the destructive red style, "Restore defaults"); Cancel is the default button.
- Settings: the "Custom thresholds" section now hides as a whole while "Customize alert thresholds" is off, instead of leaving an empty section title on the Alerts page.
- Popup: the theme's 68px scroll-edge fade (almost three rows) made the last visible readings, such as a pinned Upload, look disabled. The popup now uses a 24px fade, which still hints that more content follows.
- Disk usage now follows df(1): "used" is blocks in use and the percentage is used / (used + available). Root-reserved space no longer counts as used (on a default ext4 it inflated usage by about 5 points; on btrfs, 33.4% → 32.5%, matching df).
- hwmon limits reported as 0 (e.g. dell_ddv "high = 0 °C") are treated as not provided instead of a real 0 °C limit.
- Low-battery alerts only fire while the battery is discharging (or its status is unknown); while charging, full or not charging, a low level is no longer flagged.
- Byte and rate formatting no longer prints "1024 KiB/s" or "1024 GiB" when a value rounds up; it moves to the next unit ("1.00 MiB/s").

### Changed
- Sampling is much lighter: each sample reads only what the panel shows, and everything else at most every 25 s or as soon as the popup opens (never less than 1 s after the previous sample, because usage and rates measured over a fraction of a second are mostly noise). Firmware-backed sensors can cost milliseconds of CPU each: on a Dell Latitude 3440 a sample with the default panel went from about 240 ms to 41 ms of CPU.
- Settings are written only when something really changed, and the stored catalog is about 30% smaller. Up to Cinnamon 6.6 every write blocks the desktop for a few milliseconds. The unused "Metric to add" setting was removed.
- Alert classes and accessible names are no longer rewritten on every sample.
- Build: the shipped `applet.js` targets ES2020, so optional chaining and `??` stay as written instead of being expanded, and GLib sources return `GLib.SOURCE_REMOVE`.
- Sudden-rise pulse: the white-on-red pill is gone. Icon and value now turn red and bold for 0.7 s (1 s with the "normal" style), with no background or outline, in a red tuned for each theme: #ff5c5c on dark panels (4.7:1 on #2b2b2b) and #b3001b on light panels (7.2:1 on white). Afterwards both return to their sustained level color.
- GPU runtime power management: discrete GPUs whose `power/runtime_status` is `suspended` are no longer probed. Reading amdgpu sysfs/hwmon files or spawning `nvidia-smi` used to wake a sleeping dGPU every sample and keep it powered on hybrid-graphics laptops.
  - A sleeping GPU keeps its name, memory kind and previously discovered rows (also across a manual rescan); its readings show **Sleeping** in the panel, tooltip and popup instead of N/A or zero, and alerts ignore them.
  - The popup shows a **Power state** row (Active/Sleeping) for each GPU when the kernel exposes runtime PM.
  - `nvidia-smi` is spawned only when at least one NVIDIA GPU is awake. Intel residency deltas restart after a suspended interval.
- A GPU actual clock of exactly 0 MHz (Intel i915/Xe power-gated in RC6) is now shown as **Idle** in the panel, tooltip and popup instead of "0 MHz"; the requested clock is unchanged.
- Panel: new **Fixed value widths** option (Panel defaults, off by default). Off, every gap between metrics is the same (the theme font already uses tabular digits, so values only change width when they gain or lose a digit or change unit). On, horizontal values keep the widest width seen over the last ~12 samples so the applet never changes width; narrower values then leave space after them. The slack is a right margin outside the value, so the spike color hugs the text and the label size is never forced (no ClutterBoxLayout "natural width < minimum" CRITICALs). Vertical panels are unchanged.
- Popup: the "+" marker of readings not in the panel appears only on hover/keyboard focus; the "✓" of pinned readings stays visible. The column keeps its width, so values never shift.
- Labels: RAM and root filesystem readings read naturally ("RAM usage", "Usage of /", "Used on /", "Size of /"; pt_BR "Uso de RAM", "Uso de /"...) in the popup, tooltip and organizer. Metric IDs and saved layouts are unchanged.
- Frequencies inheriting the global precision are adaptive: "986 MHz" and "2.40 GHz" instead of "986.35 MHz". Explicit per-metric decimals still apply.
- Organizer: the Appearance column lists only per-metric overrides (format, decimals, icon, name) and shows "Default" otherwise, instead of repeating "Automatic · Inherit global · Inherit global" on every row.
- Alerts: the panel and popup show severity by color only, with critical also bold; there is no "!" marker, including for hardware alarms (which always become critical). The "!" stays only where there is no color: the plain-text tooltip, and the popup when its level colors are turned off. Screen readers hear the level ("critical", "warning", "attention").
- Alert colors meet WCAG 4.5:1 on dark and light themes. The applet reads the theme's own text color and switches to darker attention/warning/critical tones (`.cinnametrics-on-light`) on light panels and popups; the dark-theme critical red is brighter (#ff6b61, 5.1:1 on #2b2b2b instead of 3.4:1).
- Panel: readings that would look identical (same icon and same kind of value, e.g. GPU activity and GPU memory activity) automatically show their short name when their label mode is "inherit". RAM % next to RAM GiB stays icon-only, and an explicit "hide name" still wins.
- Popup: a single GPU or battery sits directly in its section instead of "Graphics devices > Intel card0"; with several devices the list returns. Rows are rebuilt (popup closed) when the count changes.
- Popup: new option **Remember expanded groups** (off by default) reopens the last expanded list the next time the popup opens.
- Organizer: rows can be reordered by drag and drop (one settings write per drop; the dragged row stays selected). Remove moved next to Hide all/Restore defaults, styled as destructive, away from Move up/down.
- Tests: the panel-editor gettext test now imports the editor with an isolated `HOME`, so a catalog installed in `~/.local/share/locale` no longer makes `npm run check` fail on a developer machine.

# 0.8.15 - Linux Mint 27 Compatibility & Release Candidate Audit (2026-12-07)

- Added Linux Mint 27 (Adrien) / Cinnamon 6.8 compatibility:
  - Added XApp Symbolic Icon (`xsi-*-symbolic`) fallbacks in the icon catalog so hardware icons resolve on modern `Mint-Y` and `Adwaita` themes when `cpu-symbolic`/`temperature-symbolic`/`fan-symbolic` are absent.
  - Preserved applet-local `locale/` translation binding across `on_applet_added_to_panel()` after Cinnamon's applet manager rebinds `~/.local/share/locale`.
  - Deferred telemetry sampling during both `Main.overview` and `Main.expo` transitions with clean signal teardown on removal.
- Fixed alert styling and settings scrolling on Cinnamon 6.8 / `Mint-Y-Dark-*` themes:
  - Split panel/popup alert CSS rules into discrete selectors so both numeric values and icons color cleanly for `attention`, `warning`, `critical` and sudden-change `spike` states without being overridden by `.applet-label`.
  - Enabled automatic vertical scrolling on the host `xlet-settings.py` `Gtk.ScrolledWindow` (`NEVER`/`AUTOMATIC`) when settings exceed shorter display heights.
- Fixed popup scroll, column alignment, and compact layout refinements:
  - Unified `.popup-menu-item` icon-to-label `spacing` (`6px` regular, `5px` compact, `0` when popup icons are hidden) and explicit `:ltr`/`:rtl` submenu padding in `stylesheet.css` so section headers and expandable items (`More CPU readings`, etc.) align vertically with metric rows across `Mint-Y` and default Cinnamon themes.
  - Wheel and touchpad scrolling over expanded readings now reaches the main popup viewport; nested menus no longer intercept scrolling or reserve additional scrollbar gutters.
  - Aligned horizontal padding and margins across main rows and nested device menus, including compact row heights, with overlay scrollbar mode.
  - Made the monitoring list vertically scrollable within a discreet, resolution-adaptive height budget while keeping the bottom action bar (`Rescan` / `Organize panel...`) fixed outside the scroll viewport so it stays visible on smaller displays.
- Pre-release code audit fixes:
  - `NetworkProvider`: stopped flagging interfaces with sentinel `speed = -1` (e.g. virtual/VM NICs) as `speedCapable`, preventing permanent `--` link-speed rows.
  - `GpuProvider`: skipped unnecessary AMDGPU sysfs reads on non-AMD GPUs, avoided duplicating GTT counters under `memory.shared.*` on APUs without dedicated VRAM, and pruned Intel `intelIdle`/`intelPathCache` entries on hot-unplug or rescan.
  - `BatteryProvider`: validated parsed `powerWatts`, `cycle_count >= 0` and `currentAmps` before exposing `"power"`, `"cycles"` and `"current"` capabilities.
  - `Formatter`: normalized negative zero outputs (`-0%`, `-0 °C`, `-0.0 °C`) to `0%` / `0 °C`.
  - `SamplingLoop`: added a generation guard and unconditional `inFlight` reset on `stop()` so stopping during a pending async read allows immediate restart and discards stale resolutions.
  - `MetricsMenu`: guarded `event.get_button()` checks on row activation and unified block-device IOPS decimal formatting with the root volume (`>= 10 ? 0 : 1`).

# 0.8.14 - Spike Visual Priority (2026-09-21)

- Fixed sustained alert colors masking a simultaneous sudden-rise pulse: while a pulse is active, the panel value now carries only the spike class and therefore displays the intended transient red before settling to attention/warning/critical.
- The symbolic icon continues to show sustained severity during the value-only pulse, preserving the restrained icon+value language introduced in 0.8.13 without making the whole metric flash.
- Same-snapshot re-renders keep the spike class exclusive on the value, so settings/orientation/theme refreshes cannot reintroduce the sustained color before the pulse timeout.
- A genuinely abrupt first transition into the critical level may now pulse once before settling critical; further abrupt changes while already critical remain suppressed to avoid repetitive red flashing.
- Added regressions for the reported RAM-style `55% -> 78%` attention+spike case, spike-over-severity visual precedence, post-pulse severity restoration, and one-shot entry into critical.
- Sampling, thresholds, hysteresis, cooldown, popup behavior and hardware providers are otherwise unchanged.

# 0.8.13 - Coordinated Alert Colors (2026-09-18)

- Sustained attention/warning/critical severity now colors both the metric's symbolic icon and its value in the panel.
- Sudden-change spike animation remains value-only: icons, labels, row backgrounds and whole cells never pulse.
- Popup metric rows mirror sustained severity on icon + value when popup alert colors are enabled, while remaining completely non-animated.
- Disabling popup alert colors clears severity from both the value and its row icon.
- Same-snapshot re-renders can refresh icon severity without restarting or interrupting an active value pulse.
- Updated regression coverage for restrained panel/popup alert styling; no metric thresholds, sampling cadence or provider behavior changed.

# 0.8.12 - Adaptive Visual Alerts (2026-09-18)

- Added a stateful `AlertEvaluator` independent from Cinnamon actors, with sustained severity, sudden-change detection, per-metric cooldown and hysteresis.
- CPU defaults: 70% elevated, 85% very elevated, 90% critical, 25 percentage-point sudden-rise trigger.
- RAM defaults: 75/85/95% with a 12 percentage-point sudden-rise trigger; root/mount storage usage defaults to 80/90/95% with a 10-point trigger; battery capacity uses inverted 20/10/5% thresholds.
- Temperature policies use hwmon `max`/`crit` when available and conservative fallbacks otherwise; custom temperature thresholds remain possible.
- High GPU utilization, throughput, clocks, IOPS and other workload metrics are deliberately excluded from default severity coloring; real hardware alarm bits remain critical.
- Panel values receive restrained amber/orange/red level colors. Sudden changes use one short red pulse only; no looping blink or repeated animation is introduced.
- Popup may show sustained level colors but never pulses.
- Pulse events are suppressed after long sample gaps/suspend, rate-limited, suppressed when already critical, and respect Cinnamon's global animations-enabled preference.
- Added an Alerts settings page with behavior toggles, popup-color preference and optional custom CPU/RAM/storage/temperature/battery thresholds.
- Changing alert preferences re-evaluates the current snapshot only and never initiates hardware I/O.
- Added regressions for abrupt-vs-gradual CPU load, hysteresis, suspend gaps, hwmon-derived temperature limits, RAM/storage/battery directionality, GPU non-alert policy, hardware alarm priority, panel pulse lifecycle, popup coloring and reduced-motion behavior.

# 0.8.11 - Vertical Panel Support (2026-09-17)

- Declared `Applet.AllowedLayout.BOTH` so Cinnamon can place CinnaMetrics on top, bottom, left and right panels.
- Added orientation-aware `PanelView` reflow: horizontal metrics remain side-by-side; vertical panels stack metric cells without rebuilding them.
- Added compact vertical unit rendering for rates, byte quantities, clocks, temperatures and technical units while keeping full unabridged values in tooltip/accessibility text.
- Explicit labels in vertical panels stack above values and are shortened to protect narrow panel widths.
- Orientation changes preserve metric actor identity, sampling cadence, popup state machinery and hardware caches.
- Added regressions for LEFT/RIGHT initial placement, live TOP/BOTTOM ↔ LEFT/RIGHT transitions, compact unit rendering and `AllowedLayout.BOTH`.

# 0.8.10 - Global Precision Profiles (2026-09-16)

- Added Appearance → Default indicator precision with Clean (0), Standard (1) and High (2) decimal profiles for glanceable temperatures and percentages.
- New and stock panel metrics now store `precision = -1` as a real “inherit global” state.
- Per-metric editor now offers Inherit global plus explicit 0/1/2/3 decimal overrides; an explicit value always wins.
- Technical quantities such as frequency/clocks, bytes, network/disk rates, latency, power, voltage/current and energy retain dedicated precision while inherited.
- Panel and tooltip share the same effective-precision resolver, so changing the global profile updates both immediately without hardware resampling.
- Panel layout schema upgraded to v4. Legacy rows that still match the former per-metric default precision migrate to inheritance; non-default custom precision remains explicit.
- Updated native GTK organizer summary, Gettext catalogs, settings help and regression coverage.

# 0.8.9 - Gettext Cache & Catalog Consistency (2026-09-16)

- Diagnosed the mixed pt_BR/English UI as stale gettext-domain caching/catalog selection, not missing translations; the affected screenshot strings already had complete pt_BR entries.
- Local runtime now binds a versioned domain (`cinnametrics@local.runtime-<version>`) to the bundled catalog, so replacing/reloading the applet in the same Cinnamon process cannot reuse an older catalog cached under the stable UUID.
- The i18n compiler emits both the stable UUID `.mo` for Cinnamon Settings and a byte-identical versioned runtime `.mo` for the local applet.
- `panel-editor.py` in the @local build always uses the bundled current-version catalog instead of preferring a possibly stale user-locale copy.
- Added development-only asynchronous synchronization of the stable UUID catalog into `~/.local/share/locale`; published UUIDs retain the standard Cinnamon/Spices translation path and do not perform this copy.
- `install-translations.sh` now installs only the stable settings domain and explicitly documents the xlet-settings process-lifetime cache.
- `i18n-status.sh` reports versioned runtime vs bundled/settings catalog hashes and representative translations separately.
- Added regressions for versioned runtime-domain selection, dev-only asynchronous settings catalog synchronization and local editor catalog priority.

# 0.8.8 - Sane Temperature & Precision Defaults (2026-09-16)

- Fresh/default panel layouts now pin `temperature.cpu.average` instead of the generic `temperature.selected` metric.
- Average CPU temperature prefers real per-core/CCD readings; hardware exposing only one recognized CPU temperature falls back to that CPU reading instead of showing N/D, while NVMe/Wi-Fi/ACPI/GPU sensors are never substituted.
- The main CPU temperature row in the popup now represents average CPU temperature; manually selected and primary/package readings remain available under “More CPU temperatures”.
- Default per-metric precision is now semantic: temperatures and percentages use 0 decimals, clocks/frequencies and byte quantities keep useful fractional precision, and load/latency/power/electrical metrics retain appropriate detail.
- Generic popup temperature and percentage sensors are rounded for cleaner at-a-glance reading; users can still select 1–3 decimal places for pinned panel metrics in the organizer.
- Temperature alarms remain visible on the average CPU metric and legacy panel formatter.
- Panel layout schema bumped to v3. Untouched v2 stock layouts migrate from selected temperature to average CPU temperature; customized selected-temperature layouts are preserved exactly.

# 0.8.7 - Pre-Soak Fixes (2026-09-16)

- Fixed stale selected-network capabilities by including `network.selected` in the `MetricRegistry` structural signature.
- Added block-device incarnation tracking with Linux `diskseq`/sysfs, forced alias refresh on hotplug and incarnation-aware diskstats baselines so a reused `sdb`/major:minor cannot inherit the previous device.
- Added subprocess cancellation hooks; timed-out/disposed `nvidia-smi` is terminated with `Gio.Subprocess.force_exit()` and missing optional helpers are backoff-cached.
- Removed synchronous gettext catalog writes from Cinnamon startup; local runtime binds the bundled catalog and the install helper handles the user locale copy for external settings processes.
- Automatic network selection now follows default-route metric before preferring a physical interface. WEXT-derived Wi-Fi quality is explicitly labeled as an estimate.
- Added `power*_cap_alarm` support to hwmon alarm discovery.
- Charge-only batteries use `voltage_min_design` for nominal full/design energy when available and expose the corresponding capabilities consistently.
- Powercap ignores long suspend/resume gaps and clears deltas on rescan.
- Intel RC6-derived GPU usage is labeled as non-idle activity rather than direct utilization.
- Added pre-soak regressions for all reproduced failures above.

# 0.8.6 - Gettext consistency hardening (2026-09-16)

- Fixed the mixed Portuguese/English UI seen on local installs by eliminating the stale-catalog split between the running applet, Cinnamon Settings and the GTK panel editor.
- The `cinnametrics@local` development build now refreshes the current-locale catalog in `~/.local/share/locale` from the bundled build catalog before binding gettext; all three UI surfaces therefore resolve the same catalog revision.
- Published/non-local UUIDs keep the official Cinnamon convention and bind only to `~/.local/share/locale`.
- Popup dynamic network and mount rows no longer use raw English suffixes even transiently; their first visible labels are translated.
- Added a source-level i18n audit that rejects visible popup/editor literals which bypass gettext, while allowing only technical identifiers such as CPU/RAM/PCI/GTT/VRAM.
- Added a read-only `tools/i18n-status.sh` diagnostic to compare bundled/user catalogs and print representative translations.
- Refined Brazilian Portuguese terminology (`Appearance` -> `Aparência`, `Panel defaults` -> `Padrões do painel`).
- Added pt_BR popup regressions for every main section and the CPU/memory expandable lists.

# 0.8.5 - Native Gettext Internationalization (2026-09-16)

- Replaced the custom Portuguese/English runtime selector with the Cinnamon/Gettext locale of the desktop session.
- English is now the canonical source language; Brazilian Portuguese ships as a complete standard `pt_BR.po` catalog.
- GJS/TypeScript runtime, GTK/Python panel editor, settings-schema strings and metadata share the same UUID gettext domain.
- Added proper gettext plural entries for tooltip overflow and panel-editor counts.
- Added deterministic POT extraction, PO completeness/placeholder validation and dependency-free MO compilation through `scripts/i18n.py`.
- Bundled compiled catalogs as an applet-local fallback and added a user-locale installer for Cinnamon Settings and other processes.
- Removed the legacy `language` setting from the schema; existing saved values are simply ignored.
- Added gettext binding, locale fallback and pluralization regressions while retaining all hardware/UX tests.

# 0.8.4 - Global Popup Accordion (2026-09-15)

- Expandable popup lists now behave as a global accordion across top-level sections: opening a list in Memory, Storage, Network, GPU, Battery or Hardware collapses a previously open list in CPU (and vice versa).
- Nested branches preserve the ancestor chain, so opening a device/sensor submenu keeps its required parent menu open while unrelated branches are closed.
- Competing nested menus are closed deepest-first to avoid stale grabs/animations across Cinnamon versions.
- Updated popup lifecycle regressions to reflect the single-active-branch model and added cross-section/ancestor-chain tests.

# 0.8.3 - Tooltip Summary & Readability (2026-09-15)

- Replaced the hardcoded hover summary with a capability-aware summary derived from the metrics actually enabled in `panel-layout`.
- Tooltip values now use the exact per-metric format, precision and units used by the panel, so storage, CPU frequency, GPU, battery and future metrics appear automatically when enabled.
- Removed the explanatory `RAM usada = MemTotal - MemAvailable` line from the tooltip and stopped presenting formulas/labels as measurements.
- Omit unavailable readings from the compact hover summary while retaining fault/disabled/invalid states and alarms.
- Added concise labels for common panel metrics, duplicate-label disambiguation, selected-interface context and a maximum of eight metric rows with an explicit overflow count.
- Preserved the v0.8.1 tooltip-lifecycle fix so live value changes/reallocations do not dismiss a summary that is already visible.
- Added regressions for the real seven-metric ThinkCentre panel, unavailable values, large layouts and duplicate labels.

# 0.8.2 - Hardening & Audit Fixes (2026-09-15)

- Replaced FileReader's hard 24-request drop with a bounded global worker queue; timeout releases capacity immediately, cancels Gio and applies per-path backoff while late callbacks remain idempotent.
- SamplingLoop no longer compensates overruns with 100 ms catch-up polling; slow hardware receives the configured interval before another sample.
- Preserved full PCI domains in stable GPU identity and added migration support for legacy short PCI metric IDs.
- Added stable block-device identities using `/dev/disk/by-id`, device-mapper UUID/name and sysfs topology fallbacks, with migration from legacy kernel-name panel metrics.
- Added capability-aware GPU/battery/network/package-power metric registration and matching popup visibility.
- Fixed hwmon percent/humidity formatting, GPU power input precedence and PWM semantics.
- Hardened powercap against resets/implausible values and aggregate all valid package domains.
- Added CPUFreq source caching, GPU/battery/storage discovery caches, rescan hooks, topology-cache pruning and dynamic popup actor garbage collection.
- MetricRegistry now skips structural rebuilds while topology/capabilities are unchanged.
- Atomic staged installer and reproducible ZIP timestamps via SOURCE_DATE_EPOCH.
- Added audit regressions for I/O saturation/timeouts, scheduler overruns, PCI domains, storage rename/migration, hotplug churn and capability gating.

# 0.8.1 - Startup & Popup Lifecycle Polish (2026-09-15)

- coleta inicial começa imediatamente e mantém o intervalo configurado apenas como cadência recorrente; uma segunda amostra única após 300 ms aquece métricas baseadas em delta (CPU, rede, disco e atividade derivada de GPU), evitando esperar 5 s pelo primeiro valor útil;
- `SamplingLoop` preserva a regra de uma única coleta em voo e volta à cadência normal de 5 s após a amostra de aquecimento;
- submenus expansíveis do popup passam a funcionar como accordion entre irmãos: abrir uma lista recolhe a lista irmã anteriormente aberta;
- ao fechar o popup por clique externo, Escape ou pelo próprio applet, todos os submenus são recolhidos para que a próxima abertura comece compacta;
- tooltip/resumo do painel deixa de desaparecer quando a largura do applet muda durante atualização de valores: o applet respeita o hide nativo de realloc do Cinnamon e restaura o tooltip apenas se ele já estava visível e o ponteiro continua sobre o applet;
- atualização do texto do tooltip também preserva/reposiciona um resumo já visível, sem exigir novo movimento do mouse;
- adiciona regressões para startup com warm-up, accordion/recolhimento de submenus e preservação do tooltip sob `notify::allocation`;
- mantém as mudanças de abstração de hardware/precisão da 0.8.0 sem alterar o padrão de atualização de 5 s.

# 0.8.0 - Hardware Abstraction & Compatibility (2026-09-15)

- adiciona `HardwareDiscovery`, uma camada comum para resolver fontes alternativas de telemetria com validação, escala, limites e proveniência `direct`/`derived`/`fallback`;
- CPUFreq passa a priorizar `cpuinfo_cur_freq`, depois `cpuinfo_avg_freq`; `scaling_cur_freq` e `/proc/cpuinfo` ficam explicitamente como fallbacks, melhorando a semântica de “frequência atual” em diferentes arquiteturas/drivers;
- hwmon passa a unir atributos da visão de classe `hwmonN` e do dispositivo físico `hwmonN/device`, conforme permitido pela ABI Linux, preferindo a visão de classe quando há duplicidade;
- hwmon ganha `humidityN_input` e fallback `*_average` para tensão, corrente e potência, além de manter labels, alarms/faults e identidade estável independente de `hwmonN`;
- GPU Intel i915/Xe deixa de assumir `gt0`: descobre múltiplos `gt*`/`tile*`, escolhe o maior clock disponível no resumo e deriva atividade a partir da média dos contadores de residência válidos;
- AMDGPU acrescenta `mem_busy_percent` e GTT usada/total, usando GTT como memória principal quando uma APU/iGPU não expõe VRAM dedicada;
- métricas GPU carregam proveniência interna por capacidade, distinguindo busy counter direto de atividade derivada por RC6/idle-residency;
- armazenamento passa a resolver o dispositivo montado e parentes pelo topology sysfs (`/sys/dev/block` e `/sys/class/block`), reduzindo dependência de regex de nomes e melhorando LVM/device-mapper/Btrfs/partições;
- device-mapper preserva o nome amigável de `/sys/class/block/dm-*/dm/name` sem misturar contadores de dispositivos diferentes;
- bateria trata separadamente `energy_*` (µWh) e `charge_*` (µAh), ignora baterias ausentes, prefere estimativas de tempo fornecidas pelo driver e só converte carga para Wh quando a tensão está disponível;
- powercap descobre qualquer domínio compatível que exponha `energy_uj`, não apenas diretórios cujo nome contém Intel/RAPL;
- `tools/diagnose.sh` vira um inventário de capacidades do kernel/driver para CPUFreq, DRM/GT, block topology, power_supply, powercap e hwmon class/device, sem coletar hostname, IP/MAC, seriais ou command lines;
- adiciona `docs/COMPATIBILITY.md` com matriz de fontes e níveis de confiança;
- adiciona regressões de compatibilidade para CPUFreq, hwmon em dispositivo físico, umidade, LVM/device-mapper, bateria charge-only, AMD GTT/APU, Intel multi-GT e powercap genérico;
- mantém o padrão de 5 s, a UI compacta da 0.7.x e a regra de não fabricar métricas ausentes.

# 0.7.2 - Intel telemetry + block I/O stability (2026-09-15)

- corrige `GLib-GIO-CRITICAL` periódico ao consultar `standard::symlink-target` em nós `/dev/*` que não são symlinks;
- StorageProvider deixa de tentar resolver `/dev/sdaX`/`/dev/nvmeX` comuns a cada amostra e usa resolução de link somente em namespaces como `/dev/mapper`, `/dev/disk` e `/dev/root`;
- partições que não expõem tempo ocupado próprio podem herdar apenas a atividade (%) do disco pai, preservando seus próprios bytes/IOPS;
- Intel i915/Xe passa a distinguir clock real/resolvido de clock solicitado; `0 MHz` é preservado como valor válido quando a GPU está ociosa;
- no caso ThinkCentre/i915 observado, `rps_act_freq_mhz=0` e `rps_cur_freq_mhz=1317` deixam de resultar em clock vazio;
- popup de GPU omite métricas realmente não expostas pelo driver em vez de preencher a seção com linhas `--`;
- diagnóstico passa a incluir `mountinfo` da raiz e `/proc/diskstats` para depuração de dispositivos de bloco.

# 0.7.1 - Compact UI + Intel GPU fallback (2026-09-14)

- popup mais estreito e responsivo; labels longas passam a encolher/usar reticências antes dos valores;
- janela Organizar painel reduzida para telas de baixa resolução, colunas com mínimos menores, botões em FlowBox e scrollbar horizontal somente quando realmente necessária;
- Intel i915: suporte aos caminhos novos `cardN/gt/gt0/rps_{act,cur}_freq_mhz` e `rc6_residency_ms`, além dos caminhos legados `gt_{act,cur}_freq_mhz`;
- Intel Xe: leitura de `tile*/gt*/freq0/{act,cur}_freq` e `gtidle/idle_residency_ms`;
- atividade Intel estimada pelo delta de residência ociosa RC6/gtidle, com primeira amostra indisponível e proteção contra reset de contador;
- grupo de GPU mostra driver e PCI mesmo quando o kernel não exporta uso/clock/temperatura;
- regressões automatizadas para i915 e Xe.

# 0.7.0 - Hardware Coverage (2026-09-14)

- CPU gains per-logical-CPU frequency, average frequency, load average 1/5/15 and uptime from Linux `/proc`.
- Adds Linux powercap/RAPL sampling with wrap-safe energy deltas, exposing CPU package power and dynamic power-domain energy/power metrics when available.
- Adds a capability-driven `GpuProvider` for DRM devices. AMD/Intel use sysfs/DRM where available; proprietary NVIDIA can optionally use `nvidia-smi` through `Gio.Subprocess` without a shell.
- GPU metrics can include utilization, VRAM used/total, core/memory clocks, temperature, power and fan data; unsupported capabilities remain N/D instead of being synthesized.
- Adds `BatteryProvider` based on `/sys/class/power_supply`: charge, status, energy, design/full capacity, power, voltage/current, cycles, health estimate and time-to-empty/full when available.
- Extends generic hwmon discovery from temperature/fan to voltage, current, power, energy and frequency using Linux hwmon ABI units.
- Storage now enumerates persistent mount points and block-device metrics, including average read/write latency in addition to throughput, IOPS and utilization.
- Network metrics gain link speed plus Wi-Fi signal dBm/quality when the corresponding Linux interfaces are available.
- MetricRegistry and popup expose the new providers dynamically; GPU/battery sections disappear completely on systems without matching hardware.
- Adds original symbolic GPU, battery and power icons; bundled icon count is now fourteen.
- Keeps the 5-second default refresh interval and all popup/panel lifecycle invariants from 0.6.x.
- Adds regression coverage for CPU system info, wireless parsing, extended hwmon units, batteries, AMD DRM GPU discovery, NVIDIA CSV parsing, disk latency/mount discovery and dynamic registry publication.

# 0.6.1 - Storage I/O Fix + 5s Default (2026-09-14)

- O intervalo padrão para novas instalações passa de 1 s para 5 s; valores já escolhidos pelo usuário não são sobrescritos.
- Corrige I/O do filesystem raiz em Btrfs e outros casos em que `/proc/self/mountinfo` usa major:minor sintético: o provider também correlaciona a origem `/dev/...` com `/proc/diskstats`.
- Resolve origens baseadas em symlink como `/dev/mapper/*`, `/dev/root` e `/dev/disk/by-*` quando possível.
- O parser de `/proc/diskstats` passa a aceitar layouts curtos de partição: leitura, gravação e IOPS continuam disponíveis mesmo quando `io_time` não é exposto.
- Quando a partição não fornece `io_time`, a atividade (%) pode usar o dispositivo físico pai, sem substituir os contadores de throughput/IOPS da partição.
- Se a entrada da partição não existir, dispositivos pais comuns (`sda3 -> sda`, `nvme0n1p2 -> nvme0n1`, `mmcblk0p2 -> mmcblk0`) são usados apenas como fallback de I/O.
- O popup preserva a origem montada (`/dev/sda3`) como identificação do filesystem mesmo quando os contadores vêm de outra entrada de bloco.
- Adiciona regressões para Btrfs com major:minor sintético, layouts curtos de diskstats, symlinks de device-mapper e fallback do dispositivo pai.

# 0.6.0 - Storage + Settings Polish (2026-09-14)

- Refaz a aba Painel como uma linha nativa compacta; o organizador completo abre em diálogo dedicado, eliminando o editor GTK comprimido/centralizado dentro de uma seção muito larga.
- O organizador possui uma única área rolável, colunas expansíveis e mantém edição/ordenação/visibilidade em tempo real.
- Adiciona StorageProvider baseado em Gio, `/proc/self/mountinfo` e `/proc/diskstats`, sem processos externos.
- Novas métricas: capacidade usada/livre/total, uso %, leitura/gravação por segundo, IOPS e atividade do dispositivo que sustenta `/` quando correlacionável.
- Adiciona seção Armazenamento ao popup e métricas ao catálogo dinâmico.
- Taxas de transferência agora deixam explícito que a unidade configurada vale para rede e disco.
- Adiciona testes de parser de diskstats/mountinfo, resets de contador, warmup, capacidade sem I/O correlacionável, painel, popup e regressão do novo organizador.

# 0.5.1 - Settings Polish + ThinkCentre hwmon regression (2026-09-14)

- Removed the nested ScrolledWindow from the main Panel editor; the Cinnamon settings page now owns vertical scrolling.
- Removed duplicate inner border/padding from the custom editor to avoid frame-on-frame rendering in Cinnamon themes.
- Add-metric dialog keeps its own bounded scroll, but uses no inner shadow and no horizontal scrollbar.
- Intro/status text uses the theme's dim-label style instead of extra visual containers.
- Custom settings row no longer repeats the “Organizar painel” description inside the already titled section.
- Unlabelled hwmon `tempN`/`fanN` channels get readable localized fallback names while real driver labels remain untouched.
- Added a 20-sensor ThinkCentre M80q Gen4 regression fixture covering coretemp, ACPI, Intel Wi-Fi, SPD5118 and NVMe.
- Verified CPU primary=Package id 0, CPU-core average=44.0 °C for the supplied fixture, SPD limits, and rejection of the NVMe 65261.8 °C bogus max threshold.
- Runtime collection providers remain generic Linux `/proc` + `/sys/class/hwmon` readers; no ThinkCentre/model-specific production branch was added.
- 162 TypeScript/integration tests + 34 preferences-controller tests.

# 0.5.0 - UX Overhaul (2026-09-14)

- Whole-row native activation with keepMenu=true; pointer + Enter/Space. No separate star button.
- Re-enable appends in activation order and retains customized fields. Hidden items are non-destructive.
- Real GTK3 custom settings editor: search, checkboxes, edit, move up/down, remove and reset confirmation.
- Four native settings tabs; technical IDs and raw number codes are no longer exposed.
- One instance settings store, one write per popup action; fix native setValue callback assumptions.
- Stable row UIDs reconcile existing panel actors when editing or reordering.
- Explicit per-item icon/label policy beats global defaults. Global no-icons now available.
- Kind-specific format choices reject byte-to-percent misuse; decimal GB and binary GiB remain distinct.
- RAM used/total/percent and selected/average/primary CPU temperatures have precise separate popup rows.
- Persistent compact grouped popup, visible membership marks and native settings shortcut.
- Four original SVGs revised: horizontal RAM, filled Wi-Fi bands, disk platter and connected terminals.
- Layout v1->v2 migration; imported duplicates preserved; normal Add avoids accidental duplicates.
- Collection providers/parsers/core/reader unchanged from 0.4.1.
- 160 TypeScript tests + 32 native-preferences controller tests (simulated APIs, not real Cinnamon/GTK).

# Changelog

## 0.4.1 - 2026-09-14

- Redesenhados os 11 SVGs simbólicos próprios do CinnaMetrics com silhuetas mais densas e traços mais grossos para legibilidade em tamanhos pequenos.
- CPU, memória, temperatura, download, upload, rede, armazenamento, Wi-Fi, ventoinha, hardware e atualização agora compartilham uma linguagem visual mais consistente.
- Mantida a recoloração simbólica via cor padrão `#2e3436`, sem dependência de fonte de ícones.
- Mantida intacta a opção de usar ícones do tema do sistema e seu fallback configurável.
- Nenhum asset do Vitals ou Papirus foi copiado; ambos serviram apenas como referência de legibilidade/contraste.
- Nenhuma alteração funcional em coleta, providers, MetricRegistry, painel dinâmico ou ciclo de vida do popup.

## 0.4.0 - 2026-09-14

- Replaced the fixed five panel indicators with a dynamic `MetricRegistry` + ordered `panel-layout`.
- Added user-selectable logical CPU metrics, RAM used/total/available, swap, selected/per-interface network metrics, derived CPU temperature metrics and individual hwmon sensors.
- Added derived average CPU temperature based on recognized per-core/CCD readings; it remains unavailable instead of pretending a package-only reading is an average.
- Added per-panel-item enable state, custom label, label visibility, icon source override, numeric format and precision.
- Added explicit automatic bytes, GiB/MiB and decimal GB/MB formats, plus percent, temperature, rate and numeric output.
- Added native Cinnamon editable-list settings; list order is panel order and Cinnamon's list widget supplies remove/edit/up/down controls.
- Added metric picker + Add button and popup stars for quick pin/unpin without closing or rebuilding the popup.
- Added one-time migration from the v0.3 fixed CPU/RAM/temperature/network settings.
- Multiple applet instances keep independent layouts through Cinnamon's instance settings.
- Preserved sampling invariants: changing layout or appearance does not trigger hardware reads; stable layouts allocate no actors during metric refresh.
- Expanded the automated suite to 119 tests, including the requested CPU0 + average CPU temperature + RAM total/used dynamic layout.

## 0.3.0 - 2026-09-14

- Added persistent, separate icon/value widgets for CPU, RAM, temperature, download and upload.
- Added 11 original symbolic SVGs; no copied Vitals code/assets.
- Added real system-theme lookup using St.TextureCache's icon theme, optional per-metric names and explicit fallback control.
- Added icon/value, icon/label/value and text-only panel modes; popup icons have a separate switch.
- Added automatic panel icon sizing and manual logical-pixel sizing. No font-icon dependency.
- Added theme-change cache invalidation; one disconnectable theme listener per instance.
- Kept menu actors, native input handling and data collection independent from icon settings/theme changes.
- Added readable text fallback for missing/unusable icons, tooltip network rates and metric accessible names.
- Kept thermal alarm markers on the panel and rejected faulty numeric payloads at presentation time.
- Preserved all 15 core/provider/parser/reader source files from v0.2.1 byte-for-byte.
- Expanded from 78 to 113 automated tests. Native Cinnamon drawing/input is still a manual acceptance step.


## 0.2.1 - 2026-09-14

### Correções prioritárias

`MetricsMenu.render()` da 0.2.0 chamava `removeAll()` enquanto o menu estava aberto. Essa chamada foi eliminada do caminho de atualização. A versão 0.2.1 separa `receive/updateValues` de `reconcile`, executado apenas antes de abrir o menu por ação do usuário. Linhas e submenus são armazenados por ID e conservados entre amostras; desaparecimento temporário vira N/D. A destruição dos atores só ocorre no descarregamento, após fechar submenus e interromper a coleta.

A abertura do popup não dispara duas leituras adicionais, como acontecia pela combinação de `on_applet_clicked` e `open-state-changed`. Isso também evita deltas de CPU/rede artificialmente curtos.

### Coleta e precisão

Leitura assíncrona cancelável, prazos, backoff, limite de concorrência e proteção contra callbacks tardios. CPU sem dupla contagem guest; RAM com fallback identificado; rede por interface, detecção de ifindex/reset e unidade explícita; hwmon com flags, validação de entradas e identidade baseada no dispositivo. Descoberta ocorre no início, a cada 60 s ou por solicitação manual, não em cada amostra.

### Usabilidade

Português/inglês no popup, chips com nomes amigáveis sem ocultar o driver, seleção individual de temperatura no painel, seleção de interface, bytes/bits, Celsius/Fahrenheit, formato da RAM, espaçamento e diagnóstico opt-in. RAM e porcentagem reunidas na mesma linha; detalhes por interface ficam em submenu. As configurações antigas de CPU/RAM/rede/temperatura/intervalo mantêm os mesmos IDs.

### Verificação

78 testes automatizados: parsers, providers, formatação, scheduler, wrapper Gio, ciclo de vida e applet completo com APIs Cinnamon simuladas. Teste adicional dos providers contra `/proc` real no Linux do ambiente. Sessão Cinnamon e hardware do usuário ainda não executados nesta versão.

## 0.2.0

Base recebida nesta conversa: popup, CPU lógica, RAM/swap, rede agregada e temperaturas/ventoinhas hwmon. O README anterior declarava testes de parser/provider, mas não cobria o ciclo de vida do popup.
