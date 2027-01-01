# Whisper Scribe

Dictate into any window with [Whisper](https://github.com/openai/whisper).
Inspired by the OpenCode plugin
[opencode-voice-dictation](https://github.com/evious/opencode-voice-dictation),
brought to the whole Cinnamon desktop.

## Features

**Dictation**

- **whisper.cpp, local and offline**: runs on the CPU, no graphics card needed (a graphics
  card can be used if whisper.cpp supports it), and the audio never leaves your computer. It uses the `whisper.cpp` package
  of your distribution.
- **Setup status**: the *Status* section of the settings checks the setup by
  itself and offers what is missing right there: installing whisper.cpp or
  downloading the selected model. Downloads show their progress, can be
  cancelled and are verified against their SHA-256 checksum.
- **Models**: `tiny-q5_1` (32 MB), `base-q5_1` (60 MB, the default),
  `small-q5_1` (190 MB), `medium-q5_0` (539 MB) and `large-v3-turbo-q5_0` (574 MB),
  chosen in the settings.
- **The model stays loaded** between dictations (a local `whisper-server` on
  127.0.0.1), so transcription starts at once. You choose how long it stays
  loaded after a dictation: not at all, 5 minutes to 4 hours, or always.
- **99 dictation languages** (100 with Large Turbo, which also knows
  Cantonese) or automatic detection, listed by name in your desktop language.
  The menu offers your recently used languages for quick switching.
- **Names and terms**: words Whisper should spell correctly, such as names or
  technical terms (comma-separated). Whisper then uses these spellings more often.
- **Threads**: automatic (about 80 % of the CPUs, max. 16) or a fixed number.
- **Graphics card**: if the installed whisper.cpp can use a graphics card (the
  applet tests this), the option *Use the GPU* appears; it is off by default.
  The *Install* button adds the package `libggml0-backend-vulkan` for this.
  If you installed the `whisper.cpp` package yourself, install that package as
  well.

**Microphone and text**

- Dictation uses the system's microphone. "Microphone settings…" opens the
  Cinnamon sound settings to choose it and check its level and volume. A
  maximum recording length can be set.
- A short rising sound marks the start of a recording, a falling one its end
  (can be switched off). The start sound ends before the microphone opens.
- The text goes to the focused window: pasted (the default; Ctrl+Shift+V in
  terminals, which the applet recognises by itself, Ctrl+V elsewhere; the
  clipboard is restored afterwards), typed (xdotool/wtype) or only copied.
  "Stop, insert and press Enter" sends a prompt right away.
- A failed recording can be retried from the menu. While recording, the panel
  icon turns red.

**Panel icon and keyboard shortcuts**: a click on the icon starts/stops
dictation, a right click opens the menu. `Super+H` (configurable) starts/stops
dictation as well. Shortcuts for "stop, insert and press Enter" and "cancel" can
be assigned.

## Requirements

- A recording program: `pw-record` (PipeWire) or `parecord` (PulseAudio); Linux Mint
  ships both.
- The `whisper.cpp` package, available from Ubuntu 26.04 and the Linux Mint
  releases based on it. On an older system, see "whisper.cpp on older systems"
  below.
- Model downloads: `curl` or `wget` (both are installed by default on Linux Mint).
- Typing mode: `xdotool` (X11) or `wtype` (Wayland).

The *Status* section of the settings shows what is installed and what is missing.

### whisper.cpp on older systems

Whisper Scribe needs the programs `whisper-server` and `whisper-cli` on the
`PATH` of the desktop session (a folder such as `~/.local/bin` counts only if
it was on the `PATH` when you logged in); it uses whatever it finds there,
wherever they come from. The project
offers no ready-made Linux downloads, but there are other ways:

- The source code and build instructions are at
  [github.com/ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp).
  Building it with Vulkan support lets it use a graphics card.
- Some distributions and package managers carry whisper.cpp already, for
  example Debian (testing), Arch Linux, Alpine and Homebrew. Check that the
  package contains both programs under these names.

## Privacy

- Recordings are processed locally and deleted afterwards (only the most
  recent failed recording is kept for "Retry").
- Models are downloaded from Hugging Face (`ggerganov/whisper.cpp`) only when you
  ask for them.

Files: models in `~/.local/share/whisper-scribe/`,
temporary audio in `~/.cache/whisper-scribe/`.

## Contributing

Notes on how the applet is built and why, for anyone who wants to change it:
[DESIGN.md](DESIGN.md).

## License and credits

This applet is licensed under the GPL-3.0.

The Whisper models are published by OpenAI under the MIT License. The applet
downloads their whisper.cpp versions from
[ggerganov/whisper.cpp on Hugging Face](https://huggingface.co/ggerganov/whisper.cpp),
which are MIT-licensed as well.

The idea follows
[opencode-voice-dictation](https://github.com/evious/opencode-voice-dictation)
by Fran Carlos. The vocabulary prompt (names and terms) is adapted from that
project, which is licensed under the MIT License; its license text is included
as `LICENSE-opencode-voice-dictation` in the applet folder.
