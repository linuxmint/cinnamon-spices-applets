# Perimeter81

Shows the Perimeter81 (Harmony SASE / Check Point SASE) VPN status in the panel and switches networks from its menu. Unofficial, not affiliated with Check Point.

- Colored icon: connected. Green by default; right-click > Configure sets a color per network.
- Spinning icon: connecting, disconnecting or switching.
- Dimmed icon: not connected. The tooltip has the network name or the state.

## Requirements

The Perimeter81 Linux agent, provided by your organization, installed and signed in. The applet only runs its command line tool, `/usr/bin/p81-helper-daemon ctl`, and stores no credentials.

If the menu says "Agent not responding", open the Perimeter81 app: that starts its service.

Tested with Cinnamon 6.6.9 on X11 and agent 10.2.1.
