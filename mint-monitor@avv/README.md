# Mint Monitor

Mint Monitor shows live history for CPU, RAM, network traffic, disk activity and CPU temperature on the Cinnamon panel. Choose which graphs to show, their size, polling interval, history and colors in the applet settings.

- Click a graph to see its history and up to three applications using the selected resource. The CPU preview shows individual logical processors and a dashed line for total CPU usage.
- Double-click a graph to open the system monitor. Pin a preview to keep it visible and drag its top bar to move it. Drag the top or right edge to resize it. Mint Monitor remembers its size and position.
- Automatic previews can show the busiest applications above a configurable threshold. They are off by default.

## Requirements

Tested on Cinnamon 6.8 under X11. Python 3 collects application rankings. Network rankings also use `ss`, provided by the `iproute2` package. They cover observed TCP connections and can miss short-lived connections. The temperature graph requires a CPU sensor exposed by the Linux kernel.

The applet reads local system counters and stops collecting the application ranking when the preview closes.

Released under the Zero-Clause BSD license (0BSD).
