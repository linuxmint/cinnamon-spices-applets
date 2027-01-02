# Audio Spectrum

Audio Spectrum turns the sound playing on your computer into a live spectrum in the Cinnamon panel. Choose from **19 skins**, from retro LED meters to fine amber lines. CAVA analyzes the audio while you control how it looks.

![LED Tower](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/led-tower.gif)

## What’s new in v2.0

See the left and right channels separately with **Stereo Split**, try two new skins and adjust sensitivity with **Ctrl + mouse wheel**. The animation timer now stops when the display settles during silence.

**Pulse** · Thin amber lines expand above and below the center of the panel.

![Pulse](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/pulse.gif)

**Wide Boys** · Broad LED columns rise from red through orange to warm white.

![Wide Boys](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/wide-boys.gif)

## Getting started

1. Open Cinnamon’s **Applets** settings, download **Audio Spectrum** and add it to your panel.
2. If prompted, choose **Install CAVA**. If you choose **Later**, you can start installation from the applet’s right-click menu. On Linux Mint, you can also run `sudo apt install cava`.
3. Play some music. The spectrum starts automatically once the applet detects CAVA.
4. Right-click the spectrum and open its settings. Choose a skin under **Spectrum design** and adjust the bar count to fit your panel.

## Stereo Split

![LED Tower in Stereo Split with treble in the center and bass at the outer edges](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/stereo-split.gif)

Open **Spectrum channel mode** to choose a layout.

- **Combined** (default) brings both channels together in one spectrum.
- **Stereo – Treble center** puts the bass at the outer edges and the treble in the middle.
- **Stereo – Bass center** puts the bass in the middle and the treble at the outer edges.

In stereo, each channel gets half the panel space. Below **60 bars**, the display temporarily switches to Combined. Your stereo layout returns automatically at 60 bars or more. Use **Stereo center separator** to toggle the dividing line.

I recommend **120 bars** for Stereo Split. My favorite is **Pulse** with Treble center and the separator turned off.

## Adjust the display

- **Sensitivity** controls how high the bars rise. Enable **Adjust sensitivity with Ctrl + mouse wheel**, place the pointer over the spectrum, hold Ctrl and scroll. A brief readout shows the new value.
- **Frequency balance** affects the display only. Choose **Original** for the familiar response, **Balanced EQ** for more midrange and treble or **Treble enhanced** for a stronger high end.
- **Appearance** controls include bar width, spacing, height and alignment. Panel colors adapt automatically. You can also select a light or dark panel manually.
- **Motion** settings control frame rate, fall speed and how long peak markers stay visible.
- **Show spectrum details on hover** lets you check the skin, sensitivity, bar count, FPS and software versions.

In panel edit mode, the preview turns translucent as you drag the applet so you can see Cinnamon’s green drop target.

![Audio Spectrum settings](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/settings.webp)

## More skins

**Cassette Deck**

![Cassette Deck](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/cassette-deck.gif)

**Neon Line**

![Neon Line](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/neon-line.gif)

**Amber Analyzer**

![Amber Analyzer](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/amber-analyzer.gif)

**Pixel Plasma**

![Pixel Plasma](https://raw.githubusercontent.com/linuxmint/cinnamon-spices-applets/master/audio-spectrum@CrazySwede87/docs/images/pixel-plasma.gif)

## CAVA and troubleshooting

I recommend **CAVA 0.10.7 or later** when available from your distribution. Linux Mint 27 already offers 0.10.7. Mint 22.3’s CAVA 0.7.4 works in compatibility mode and can miss brief treble peaks.

If the bars barely move, check the volume in your player and adjust input sensitivity. Audio Spectrum remembers separate sensitivity values for older and newer CAVA versions.

If CAVA exits unexpectedly, the applet tries to restart it. After three failed attempts, right-click and choose **Restart CAVA**. If the display freezes, **Restart Audio Spectrum** reloads the applet and keeps your settings.

### Tested environments

| Linux Mint | Cinnamon | Session | CAVA |
| --- | --- | --- | --- |
| 22.3 (installed) | 6.6.9 | X11 | System 0.7.4 |
| 27 Adrien (live USB) | 6.8.7 | X11 | System 0.10.7 |

Wayland has yet to be tested for this release.

## Bug reports and feature requests

Report bugs or request features through [GitHub Issues](https://github.com/CrazySwede87/audio-spectrum-cinnamon/issues).

## Contributors

A special thank you to [claudiux](https://github.com/claudiux) for his support, French translation, code contributions and help bringing Audio Spectrum to Cinnamon Spices. His [Enhanced Sound](https://cinnamon-spices.linuxmint.com/applets/view/306) applet also served as a source of inspiration during development.

Thank you to [haggen88](https://github.com/haggen88) for the original Spanish translation of Audio Spectrum.

## License

Copyright (C) 2026 CrazySwede87

Audio Spectrum is licensed under the GNU General Public License version 3.
