# Panel Pet

A picture or GIF that lives in your Cinnamon panel and reacts to hover and clicks. Comes with a pixel-art slime, but meant for your own images.

## Install

Put the `panel-pet@ExecuteR1337` folder (or a symlink to it) in `~/.local/share/cinnamon/applets/`, then add it via System Settings > Applets.

## Images

Each image setting takes one file:

- **PNG, JPG, SVG**: still picture
- **GIF**: animation, with its own speed multiplier

Each image field has a **Reset** button to go back to the default. Whenever the built-in slime is shown (default, reset, or your image failed to load), it comes with its own hover and click animations. With your own image they stay off unless you set your own.

GIF is limited by 256 colors and on/off transparency, good for pixel art, but may be jagged on soft edges. To turn your PNG frames into GIF:

```bash
convert -dispose background -delay 15 -loop 0 frame_*.png pet.gif
```

Where `-delay` is in 1/100 s. Number frames with leading zeros (`frame_01.png`). For ImageMagick 7: `magick` instead of `convert`.

## Settings

| Tab | What it does |
|---|---|
| General | Image, size relative to panel, sharp scaling, idle animation on/off and speed (shown only for GIFs) |
| Hover | Tooltip and/or a hover image with its own speed |
| Click | Click animation, speed, number of loops. Random message from your list as a notification |
| Command | Runs a shell command on click with definable timeout. Can show the last lines of its output as a notification |

## Commands

- They run as you, in the background, without a terminal, so they can't ask anything. Add `-y` where a command would ask for confirmation.
- For root use `pkexec` instead of `sudo` (it shows a password dialog), e.g: `pkexec apt update`. Several root commands should be grouped, e.g: `pkexec sh -c 'apt update && apt upgrade -y'`. Time spent in the dialog counts toward the timeout.
- On timeout, the command and everything it started is stopped.
- Notification text can be defined by user: `{output}` = last N lines of output, `{code}` = exit code (numeric or `timeout`).

## Resources

Frames are downscaled to panel size on load, identical consecutive GIF frames are merged, and a still image (or a GIF with idle animation off) runs no timer. Hover and click images load only if enabled.

## Debugging

If any problems, check the Looking Glass > Log tab, lines start with `[Panel Pet]`. Restart Cinnamon (Ctrl+Alt+Esc) after editing any code. Changes made in Configure apply live.
