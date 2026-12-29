# Intel CPU Energy Mode

Displays the Intel CPU energy-performance preference (EPP) in the Cinnamon panel and lets you switch between power and performance modes.

## Modes

- **Quiet / battery balanced**: Prioritizes lower power use and quieter operation while keeping enough responsiveness for everyday tasks such as web browsing, office work, and media playback. CPU frequency will generally remain lower or rise only as needed, reducing heat and battery use. The CPU may run more slowly during sustained or demanding workloads, and fans are usually less active, though fan speed is controlled by the system firmware and not directly by this mode.
- **Balanced performance**: Keeps a middle ground between efficiency and speed. CPU frequency rises for active workloads and falls again when demand is low, providing responsive performance for normal work with moderate power use and heat. Fan activity will vary with system temperature and is not set directly.
- **Maximum performance**: Prioritizes CPU responsiveness and favors higher clock speeds for demanding applications. It can increase power consumption, heat output, fan activity, and battery use, especially under sustained load. Actual frequency may still be limited by CPU temperature, power limits, workload, and firmware settings.
- **Maximum power saving**: Prioritizes minimum power use and lower temperatures over speed. CPU frequency is kept as low as the current workload allows, which is useful for light tasks and extending battery life. It may reduce responsiveness and application or game performance. Fan speed is usually lower, but exact behavior depends on firmware and temperature controls.

## Requirements

- An Intel CPU with `/sys/devices/system/cpu/cpu*/cpufreq/energy_performance_preference` controls
- `sudo`
- `zenity`
- Optional: `powerprofilesctl`

The applet asks for administrator authentication before changing CPU settings. `powerprofilesctl` is also updated when it is available, but the applet writes the selected EPP value directly to every CPU when permitted.

## Files

The applet installs its complete contents inside `intel-cpu-power-mode@termuxBash`.
