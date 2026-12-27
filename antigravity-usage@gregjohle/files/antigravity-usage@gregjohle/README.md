# Antigravity Usage Monitor (Cinnamon Applet)

A Cinnamon desktop panel applet that displays your Antigravity CLI (`agy`) account quota usage for both the rolling 5-hour window and weekly limit.

## Features

- Displays **5-hour used % (with time remaining until reset)** and **weekly used %** directly in the Cinnamon panel.
- Color-coded usage thresholds:
  - **Green:** ≤ 60%
  - **Yellow:** > 60% and ≤ 80%
  - **Red:** > 80%
- **Hover tooltip** shows detailed usage and local reset times for all model groups (e.g., *Gemini Models* and *Claude and GPT models*).
- **Click to refresh** on demand, plus configurable background polling interval.
- Configurable **panel model group** (*Gemini Models*, *Claude and GPT models*, or *Highest usage across groups*) and optional custom `agy` binary path.
- Runs `agy usage --json` asynchronously via `Gio.Subprocess` so it never blocks the Cinnamon UI.

## Requirements

- Cinnamon desktop environment
- [Antigravity CLI (`agy`)](https://antigravity.google/) installed and authenticated

## Installation

Clone this repository into your Cinnamon applets directory:

```bash
git clone https://github.com/gregjohle/cinnamon-antigravity-usage.git \
  ~/.local/share/cinnamon/applets/antigravity-usage@gregjohle
```

Then enable it:
1. Right-click your Cinnamon panel → **Applets**.
2. Search for **Antigravity Usage Monitor** and click **+**.
3. Click the gear icon to configure the update interval, displayed model group, or custom `agy` path.
