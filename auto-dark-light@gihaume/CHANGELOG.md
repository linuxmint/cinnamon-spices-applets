# Changelog

The format adheres to [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and [SemVer 2.0.0](https://semver.org/spec/v2.0.0.html)

## [2.0.0] - 2026-12-01 - [#9381](https://github.com/linuxmint/cinnamon-spices-applets/pull/9381)

Extensive rewrite for better maintainability and feature support.

### Added

- Manual switching schedule per twilight ([#6758](https://github.com/linuxmint/cinnamon-spices-applets/issues/6758)).
- Sun level of the twilights computed from the location ([#7247](https://github.com/linuxmint/cinnamon-spices-applets/issues/7247)).
- Keybinding to toggle appearance ([#7923](https://github.com/linuxmint/cinnamon-spices-applets/issues/7923)).
- Indicator of the next appearance update schedule.
- Indicator of the twilights computed from the location as a widget instead of the previous notification triggered from a button.
- Indicator of the coordinates (location) derived from the system's time zone.
- Every remaining desktop background setting in the presets: picture aspect, slideshow delay and random order, colors and shading.
- Date of the last save of each preset.
- Automatic saving of the current appearance's themes and backgrounds presets on each change of the system settings, with a button to copy the other appearance's preset into it.
- Switch to disable the themes presets application.
- Indicator of the auto mode being overridden.
- Warning panel icon, tooltip and notification when the twilights cannot be computed (no location known for the system's time zone).

### Changed

- Applet name to be "Automatic dark/light appearance".
- Every previous "mode" textual reference to be "appearance".
- Appearance to be the applet's own state instead of a mirror of the system's color scheme (the default/light/dark preference given to third-party applications), which becomes a setting of the themes presets.
- Applet's settings:
  - Labels and tooltip reworded.
  - Commands switch to be one for both appearances instead of one per appearance.
  - Pages reorganized as Control, Themes, Backgrounds and Commands.
- Time zone coordinates local database to be the same as the ones used by Cinnamon Settings Daemon's Night Light (`tzdata`).
  - Note that there can still be some difference in the computed twilight times as the calculation is done differently.
- Improvement of logging and notifications types for better look and behavior.

### Removed

- Dependency on `make` and `g++`.
- Display of the themes and backgrounds presets fields in the applet's settings.
- Auto mode override kept after a restart of the applet, and ended after a sleep spanning both twilights.

### Fixed

- Presets and commands to no longer be triggered without an appearance change ([#8153](https://github.com/linuxmint/cinnamon-spices-applets/issues/8153)).
- Twilight computation to work through polar day and night.
- Applet to launch when the system's time zone has no known location, such as on a new live session, instead of silently failing ([#7258](https://github.com/linuxmint/cinnamon-spices-applets/issues/7258)).

### Internal

- Layered architecture for better modularity: functional core, reactive shell, decoupled platform, applet-specific wiring at the edge.
- Review of every module towards simplicity and purity.
- Use of TypeScript sources, compiled to JavaScript.
- Use of MobX for scalable reactive state propagation.
- Use of GJS's native ES modules.
- Use of Vitest for unit testing.
- Replacement of the C++ wall-clock adjustment listener by Cinnamon's own wall clock module (`CinnamonDesktop.WallClock`).
- Documentation of the design and integration rationale.

## [1.2.6] - 2025-05-18 - [#7257](https://github.com/linuxmint/cinnamon-spices-applets/pull/7257)

### Fixed

- Custom commands launching to correctly support `;` shell feature ([#6549](https://github.com/linuxmint/cinnamon-spices-applets/issues/6549)).

## [1.2.5] - 2025-05-18 - [#7256](https://github.com/linuxmint/cinnamon-spices-applets/pull/7256)

### Added

- Explicit notification for not supported versions of Cinnamon ([#7207](https://github.com/linuxmint/cinnamon-spices-applets/issues/7207)).

### Fixed

- `g++` dependency wrongly verified as `gcc`.

## [1.2.4] - 2025-05-13 - [#7217](https://github.com/linuxmint/cinnamon-spices-applets/pull/7217)

### Changed

- Internal:
  - Use of TypeScript checking via JSDoc.
  - Renaming of a lot of code things.

## [1.2.3] - 2025-04-28 - [#7140](https://github.com/linuxmint/cinnamon-spices-applets/pull/7140)

### Fixed

- Desktop background to be applied to either file or folder depending if slideshow is enabled ([#7138](https://github.com/linuxmint/cinnamon-spices-applets/issues/7138)).
- Background's file/folder to support non-ASCII URIs.

## [1.2.2] - 2025-01-23 - [#6797](https://github.com/linuxmint/cinnamon-spices-applets/pull/6797)

### Fixed

- Missing import in time change listener's `main.cpp` for `g++` 14.2 ([#6791](https://github.com/linuxmint/cinnamon-spices-applets/issues/6791)).

## [1.2.1] - 2024-10-22 - [#6524](https://github.com/linuxmint/cinnamon-spices-applets/pull/6524)

### Added

- Shell features support for custom commands launching.

### Changed

- Custom commands launching's list's `Active` attribute to default to `true`.

## [1.2.0] - 2024-10-22 - [#6521](https://github.com/linuxmint/cinnamon-spices-applets/pull/6521)

### Added

- Custom commands launching.

## [1.1.0] - 2024-09-02 - [#6361](https://github.com/linuxmint/cinnamon-spices-applets/pull/6361)

### Added

- Desktop background support ([#6354](https://github.com/linuxmint/cinnamon-spices-applets/issues/6354)).

## [1.0.1] - 2024-08-26 - [#6344](https://github.com/linuxmint/cinnamon-spices-applets/pull/6344)

### Fixed

- `GLib.DateTime` used methods to be compatible with `GLib` < 2.80 ([#6341](https://github.com/linuxmint/cinnamon-spices-applets/issues/6341)).

## [1.0.0] - 2024-08-26 - [#6329](https://github.com/linuxmint/cinnamon-spices-applets/pull/6329)

### Added

- Initial release
