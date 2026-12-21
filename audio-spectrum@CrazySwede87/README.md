# Audio Spectrum

A real-time system audio spectrum visualizer for the Cinnamon desktop.

Audio Spectrum displays the audio currently playing on your system directly in the Cinnamon panel, with multiple visualization styles and configurable animation settings.

## Features

- Real-time system audio visualization
- Stereo analysis that avoids phase cancellation
- 17 visualization styles:
  - Classic LED
  - 80s Car Stereo
  - Dot Matrix
  - Classic Spectrum
  - Fire
  - Neon Line
  - VU Meter
  - 1980s Digital
  - Oscilloscope
  - Classic Neon
  - Vacuum Fluorescent
  - Amber Analyzer
  - LED Tower
  - Futuristic Dashboard
  - Oscilloscope Blocks
  - Cassette Deck
  - Pixel Plasma
- Adjustable number of EQ bars and audio sensitivity
- Automatic width based on bar count, bar width and spacing
- Automatic panel-height fitting or manually selected visualizer height
- Top, center or bottom alignment in manual-height mode
- Selectable 20, 25, 30 or 60 FPS
- Adjustable fall speed and optional peak hold
- Automatic light/dark panel contrast detection with manual Light and Dark overrides
- Theme-aware outlines and cleaner segmented skins for reliable contrast on light panels
- Restore-defaults button

## Requirements

Audio Spectrum uses CAVA as its audio analysis backend. CAVA 1.0 or newer is recommended.

On Debian, Ubuntu and Linux Mint systems, the distribution package can normally be installed with `sudo apt install cava`.

Audio Spectrum checks the CAVA version at startup and when a CAVA executable changes on Cinnamon's search path. When it detects a new version, it restarts its own CAVA process automatically.

Audio Spectrum remembers separate sensitivity settings for the two analysis engines. CAVA versions before 0.8 start at 23% and support up to 128 frequency bands per channel. CAVA 0.8 and later start at 650%. When switching back to a previously used engine, the applet restores your last sensitivity for that engine.

**Upgrading from 1.3 with CAVA older than 0.8** resets sensitivity to 23% once, even if you previously adjusted it. This gives you a starting level calibrated for the new frequency balance. You can then adjust sensitivity as usual.

On CAVA 0.7.x, Audio Spectrum also adjusts the frequency balance of the visualization to bring out bass and reduce excessive midrange peaks. Frequency resolution and bar positions can still differ from CAVA 1.0.

Fall speed is controlled by the applet and ranges from 50% to 1000%. The default is 500%. This avoids applying two fall animations on older CAVA versions.

## Usage

1. Add **Audio Spectrum** to the Cinnamon panel.
2. Play audio on the system.
3. The spectrum visualizer will react to the currently playing audio.
4. Right-click the applet and open its settings to customize the visualization.

## Configuration

The applet settings allow you to select the visualization style and configure the number of bars, sensitivity, bar geometry, height, alignment, panel color mode, animation speed, fall speed and peak hold.

The **Panel color mode** setting defaults to **Auto detect**, which reads the panel background and applies the appropriate contrast treatment. **Light panel** and **Dark panel** can be selected manually for transparent or customized themes.

### Audio level and visualization height

Audio Spectrum analyzes the audio level produced by the playing application. For the strongest response and full use of the available visualization height, set the volume inside the application—such as YouTube or a media player—to 100%.

Use the system volume to control the actual listening level. Changing or even muting the system volume does not affect the visualization. Lowering the volume inside the playing application, however, reduces the signal received by Audio Spectrum and results in shorter bars.

The **Audio sensitivity** setting can be used to fine-tune the visual response for different applications and audio sources.

## Bug reports and feature requests

Report bugs or request features through [GitHub Issues](https://github.com/CrazySwede87/audio-spectrum-cinnamon/issues).

## License

Copyright (C) 2026 CrazySwede87

Audio Spectrum is licensed under the GNU General Public License version 3.

