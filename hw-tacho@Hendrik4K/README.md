# Hardware Tacho

Tiny live gauges for **GPU load, VRAM, CPU load and RAM** in the panel.

- **Green arc:** load. Its tip turns yellow as the temperature gets close to the throttling limit.
- **Lilac arc:** memory in use. The tip runs into pink as it fills up.
- **🔥 Flame** under the label: the chip is throttling because of heat.
- **★ Star** on the needle: the GPU has reached its power limit.
- **Hover** over GPU/CPU: shows the temperature.
- **Tooltip:** only appears when there is something to report (throttling, or close to the limit).
- **Click:** opens the system monitor.

## Requirements

- CPU: AMD Ryzen (k10temp/zenpower), Intel (coretemp), Raspberry Pi.
- GPU: AMD Radeon with the amdgpu driver. With NVIDIA or Intel graphics the GPU part stays hidden.

## Resources

The applet reads a few small files in /sys and /proc, with no helper programs, root or network. It runs one timer (every 2 s by default). Gauges only redraw when their value changes.

## Settings

Show or hide the GPU, CPU and memory gauges, set the update interval (1–5 s), switch smooth needles on or off, and set the command run on click.

Source code and demo: https://github.com/Hendrik4K/hardware-tacho
