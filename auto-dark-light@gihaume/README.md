# Automatic dark/light appearance

> *While the day thrives on bright light, the night rests in dark light.*

This Cinnamon applet brings the ability to switch between dark and light appearances, either manually or automatically at twilight times based on a location or user-set schedules.

Both appearances store and recall their own presets of:
- themes settings,
- backgrounds settings,
- shell commands.

Requires Cinnamon 5.8 or later.

## Features

- Saves the system themes and backgrounds settings into the current appearance's presets on each system change,
  - or into either appearance's presets in one click.
- Syncs the location (geographical coordinates) with the system time zone (`Region` and `City` settings) using a local database,
  - or supports any location within ±80°N entered manually.
- Computes twilight times from the location and a set of sun levels,
  - or supports a fixed manual time for either twilight, or both.
- Always syncs with system changes of time zone and time (useful after a sleep wake up).
- Switches the appearance with a single click on the panel icon or a keyboard shortcut,
  - and toggles the auto mode with a middle-click on the panel icon.
- Aims for close integration with Cinnamon, following its settings, notifications and conventions.

## Panel icon

<div style="display: flex; align-items: center; margin-top: 20px; margin-bottom: 20px;">
    <img src="https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/auto-dark-light@gihaume/files/auto-dark-light@gihaume/5.8/icons/light-symbolic.svg" alt="Light" width="75" height="75" style="margin-right: 20px;">
    <span><b>Manual mode, light</b>: will stay as is</span>
</div>
<div style="display: flex; align-items: center; margin-top: 20px; margin-bottom: 20px;">
    <img src="https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/auto-dark-light@gihaume/files/auto-dark-light@gihaume/5.8/icons/dark-symbolic.svg" alt="Dark" width="75" height="75" style="margin-right: 20px;">
    <span><b>Manual mode, dark</b>: will stay as is</span>
</div>
<div style="display: flex; align-items: center; margin-top: 20px; margin-bottom: 20px;">
    <img src="https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/auto-dark-light@gihaume/files/auto-dark-light@gihaume/5.8/icons/auto-symbolic.svg" alt="Auto" width="75" height="75" style="margin-right: 20px;">
    <span><b>Auto mode</b>: will switch at twilights</span>
</div>
<div style="display: flex; align-items: center; margin-top: 20px; margin-bottom: 20px;">
    <img src="https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/auto-dark-light@gihaume/files/auto-dark-light@gihaume/5.8/icons/auto-inverted-symbolic.svg" alt="Auto unsynced" width="75" height="75" style="margin-right: 20px;">
    <span><b>Auto mode, unsynced with daylight</b>: will even out at next twilight</span>
</div>
<div style="display: flex; align-items: center; margin-top: 20px; margin-bottom: 20px;">
    <img src="https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/auto-dark-light@gihaume/files/auto-dark-light@gihaume/5.8/icons/on-warning-symbolic.svg" alt="Warning" width="75" height="75" style="margin-right: 20px;">
    <span><b>Warning</b>: identified issue, notified with help</span>
</div>
<div style="display: flex; align-items: center; margin-top: 20px; margin-bottom: 20px;">
    <img src="https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/auto-dark-light@gihaume/files/auto-dark-light@gihaume/5.8/icons/on-error-symbolic.svg" alt="Error" width="75" height="75" style="margin-right: 20px;">
    <span><b>Error</b>: unexpected issue, won't work, notified with one-click report button</span>
</div>

- **Click**: toggles light/dark appearance
- **Middle-click**: toggles auto mode

Note: toggling the appearance in auto mode overrides it, the auto mode stays on.

## Design

- Built on deep, fine-grained reactivity for guaranteed consistency and minimal idle cost:
  - updates only happen at twilights and on system or settings changes.
- Designed to be deterministic, type-safe and backed by integration tests, meant to evolve and adapt, around a layered architecture:
  - functional core, reactive shell, decoupled platform, applet-specific wiring at the edge.

## Feedback

- Add a `⭐ Score` on the [Cinnamon spices page](https://cinnamon-spices.linuxmint.com/applets/view/397)'s top if you like this applet.
- Report issues or feature requests on the [GitHub repository](https://github.com/linuxmint/cinnamon-spices-applets/issues?q=is:issue+is:open+auto-dark-light@gihaume).
- [Buy me a coffee](https://buymeacoffee.com/gihaume) if you'd like.
