# Whisper Scribe: design notes

Notes for anyone who wants to change this applet. They explain why it works
the way it does, so that a change does not undo a decision by accident. The
user-facing description is in `README.md`.

## Scope

Whisper Scribe dictates into the focused window: the user speaks, the text
appears. It is a panel applet; a left click starts and stops a dictation, the
right-click menu holds only what is needed during use.

Decisions that define the scope:

- **Local whisper.cpp only.** No cloud or API engine. The audio never leaves
  the computer.
- **No binaries in the applet and none downloaded by it.** The Spices rules
  forbid both. whisper.cpp comes from the distribution package; the applet
  only offers to install it (`pkexec apt-get install whisper.cpp`, plus its
  Vulkan backend, see "Engine"; available from Ubuntu 26.04 and the Linux Mint
  releases based on it). Model files are data, not programs.
- **The output is never translated.** The dictation language defaults to
  "Automatic".
- **Always the system's default microphone.** There is no device list; the
  "Microphone settings…" button opens the Input page of the Cinnamon sound
  settings, which chooses the device and shows its level.
- **Menu:** the dictation language plus situational items (stop, cancel,
  retry, cancel download). Models are chosen, downloaded and deleted in the
  settings, in the "Status" section.

## Files

| File | Job |
| --- | --- |
| `applet.js` | Panel, menu, hotkeys, notifications, the `Dictation` state, inserting the text, setup actions called from the settings |
| `catalog.js` | `UUID`, the model list with size and SHA-256, the engine package name |
| `whisper.js` | `WhisperEngine`: finding the programs, the persistent `whisper-server`, transcription through the server or `whisper-cli` |
| `recorder.js` | Recording with `pw-record` or `parecord`, repairing the WAV header, the speech check |
| `net.js` | HTTP with libsoup 3, model download through `curl` or `wget` |
| `util.js` | Async helpers for processes and files, on `Gio._promisify` |
| `settings_widgets.py` | Custom widgets of the settings window, above all the "Status" section |
| `settings-schema.json` | All settings and the layout of the settings window |
| `languages.json` | The language codes of whisper.cpp, by number |

`catalog.js` and `settings_widgets.py` repeat a few facts (UUID, folder name, package name,
recorder names, model sizes). Keep them in sync.

The dictation languages come from whisper.cpp's language table (`g_lang` in
`src/whisper.cpp`), which has a number for each language and no way to ask for
it. `languages.json` holds its codes in the order of those numbers. A model
knows the first N of them, where N follows from the size of its vocabulary
(`n_vocab` in the header of the model file: 51865 gives 99 languages, 51866
gives 100, the extra one being Cantonese, `yue`); `WhisperEngine.languageCount`
reads it, so a new model needs no change here. whisper.cpp itself does not
check the language against the model, so the applet must not offer one the
model lacks.

The applet writes the offered languages, "Automatic" first and the others
sorted by their names, into the hidden setting `language-options` as
`[code, name]` pairs; the menu and the language combo box of the settings
window (`LanguageComboBox`) both read it. The names come from
`Intl.DisplayNames` in the language of the desktop, so they need no
translation. `_refreshSetup` rewrites the setting, so it follows the selected
model, also when that model arrives by download. While the number of languages
is not known (no model file) the first 99 are offered, and a chosen language
is then not reset. If the model is known and lacks the chosen language, it goes
back to Automatic and the user is told. The menu remembers more recent languages
than it shows, so that they return with a model that knows them.

After a new whisper.cpp release run `tools/check-languages.py`: it compares
`languages.json` with the table in the source, and `--write` updates it. The
`tools` folder belongs to the repository only and is not installed with the
applet. Should whisper.cpp ever report its languages itself, the script and the
fixed list can go.

## One dictation

`Dictation` (in `applet.js`) is one run from the click to the inserted text.
Phases: `checking` (is the setup complete?), `starting` (start sound,
opening the microphone), `recording`, `transcribing`. A stop or a cancel may
come in any phase. They only set a signal on the `Dictation`; the code acts on
it at its next step, after every `await`. `_runDictation()` is the single
place where every dictation ends, whatever way it ended.

A cancel frees the panel at once (`_endDictation`); the cancelled dictation
cleans up in the background. A retry is a `Dictation` that starts in the phase
`transcribing` with the kept recording.

Things that are easy to break:

- **The start sound must not be recorded.** It plays, then the applet waits
  `SOUND_LEAD_MS` before it opens the microphone. Only a cancel cuts the wait
  short.
- **A stop while the microphone is still opening** is remembered and acted on
  as soon as recording runs.
- **A failed transcription keeps the recording** as `last-failed.wav` (only the
  latest one) so that "Retry last recording" works. A cancelled retry keeps it.
- **Recordings without speech skip Whisper.** Whisper takes seconds for them
  and often invents text. `checkRecording()` classifies the samples as
  `speech`, `noise` or `silent`. Only `silent` (a muted microphone) gets a
  notification; an accidental click needs none. The thresholds are a balance:
  too strict and a one-word dictation is thrown away unnoticed, too loose and
  a click reaches Whisper.
- **A cancel during the transcription stops `whisper-server`.** The server
  would go on with the cancelled request and make the next one wait. It loads
  again with the next dictation.
- **A settings change that restarts the server waits for a running
  dictation** (`_stopServerWhenIdle`), or the dictation would fail.
- **The text outlives the audio.** The recording is deleted before the text is
  inserted; if inserting fails, the text goes to the clipboard.

## Recording

- `pw-record` first, `parecord` as the fallback, 16 kHz mono 16-bit: the format
  whisper.cpp expects.
- A recorder that cannot open the device exits at once, so `startRecording`
  waits `START_GRACE_MS` and tries the next program if it exited.
- The recorder is stopped with SIGINT so that it finishes the WAV file. A
  recorder that had to be killed leaves zero sizes in the header, which
  whisper.cpp rejects; `_repairHeader` fills them in.
- `parecord` needs a low latency, or it drops the last second when stopped.
- The sound check is a plain function with a tight loop. The same loop in an
  async function froze the desktop noticeably.

## Engine

- `whisper-server` runs on `127.0.0.1` on a free port, on the CPU (`--no-gpu`)
  unless *Use the GPU* is on.
  The model stays loaded for the time chosen in "Keep the model loaded". It is
  started while the user speaks (`_warmUpEngine`), so it is ready when the
  recording ends. The server is restarted when binary, model or thread count
  change (the `key` in `ensureServer`).
- The option *Use the GPU* appears only if `whisper-cli --help` reports a
  graphics card (see `canUseGpu`). The test runs at start, after an
  installation and when the settings window opens (`onSettingsOpened`), the
  only moments its answer can change. Only the Vulkan form of the report was
  seen in practice; the CUDA and ROCm form follow the ggml source.
- The *Install* button adds the Vulkan backend `libggml0-backend-vulkan` (about
  55 MB) when the distribution offers it: the `whisper.cpp` package alone
  computes on the CPU only, and Vulkan serves graphics cards of any make. The
  CUDA backend is not in the Ubuntu archive, and the ROCm (HIP) one needs about
  1.8 GB. Users who installed `whisper.cpp` before get only the README hint.
- Without a server, or with "No, load it for every dictation", `whisper-cli`
  transcribes the file.
- The glossary ("Names and terms") becomes a short "Glossary: …" prompt. It
  biases the spelling, it cannot force it.
- Whisper marks silence and noise with tags such as `[BLANK_AUDIO]`;
  `cleanTranscript` removes them.
- **Segments and line breaks.** The text from whisper ends every segment with
  a line break. `whisper-server` cuts segments at about 60 characters, inside
  a word too, unless the request sets `max_len` (the applet sends 1000). A
  segment that starts a word begins with its own space, one that continues a
  cut word does not. So `cleanTranscript` deletes the line breaks and must
  never turn them into spaces, or words fall apart ("Ze ilen").

## Models and downloads

- The offered models are quantized (q5) ones up to about 600 MB. Larger ones
  are too slow on a CPU.
- They come from a **fixed revision** of `ggerganov/whisper.cpp` on Hugging
  Face. Size and SHA-256 in `catalog.js` belong to that revision. A model file
  is kept only if its checksum matches, and it is written through a `.part`
  file.
- The download runs in `curl` (or `wget`) as a separate process. Streaming a
  large file through the Cinnamon process proved unreliable and kept its main
  loop busy. Progress is read from the size of the `.part` file.
- A download or installation is shown in the panel and, through
  `~/.cache/whisper-scribe/job.json`, in the "Status" section of the settings window.

## Inserting the text

- **Pasting (default):** the text goes to the clipboard, then Ctrl+V is sent
  with a Clutter virtual keyboard, the way Cinnamon's on-screen keyboard
  works. Terminals take Ctrl+Shift+V. A terminal is recognised by the window
  class (`TERMINALS` in `applet.js`), which stays the same whatever the title
  says. Unknown terminals, terminals embedded in editors, and xterm are an
  accepted limit.
- **Typing:** `xdotool` (X11) or `wtype` (Wayland); if the tool is missing the
  text is pasted instead.
- **Clipboard only:** copies the text and notifies.
- The old clipboard text is restored after pasting, if the user wants that.
- The white highlight of pasted text in a terminal comes from bash itself.

## Settings window

The "Status" section is a custom widget that checks the setup by itself while
the page is shown (whisper.cpp, the selected model, a recorder, the typing
tool) and offers the missing step. Its buttons call methods of the applet
through Cinnamon's `activateCallback` D-Bus call, like normal settings buttons.
Models that are downloaded but not selected get a row of their own to delete
them.

## Cinnamon pitfalls

- **`require()` loader (Cinnamon before 6.8):** it exports only top-level
  `var` and `function` declarations, not `const`, `let` or `class`. It also
  skips names that equal a built-in import ignoring case (that is why the
  function is called `fetchText`, not `getText`). Cinnamon 6.8+ has a native
  importer; `_module()` in each file picks whichever exists.
- **The module cache is keyed by the file size.** While developing, a change
  that leaves a module's size the same may not be reloaded.
- **`settings.setValue()` emits no `changed::` signal.** Whatever must react to
  a value the applet sets itself has to be called by hand.
- **`metadata.uuid` can differ from `UUID`** in a development copy
  (`devtest-…`). Use `metadata.uuid` for the settings, `UUID` for data
  directories and translations.
- **Everything must be asynchronous.** No synchronous file, process or network
  calls in the shell process; external programs always get an argument vector,
  never a shell string. `Gio._promisify` turns the `_async`/`_finish` pairs
  into promises (note that `communicate_utf8_async` then resolves to
  `[stdout, stderr]`, without the success flag of the `_finish` call).
- **The loader reads top-level `var`, `const`, `let`, `function` and `class`
  at the start of a line.** An exported `async function name` is not found;
  write `var name = async function`.
- **Runtime data** goes to the cache and data directories, never into the
  applet's own folder (updates overwrite it).

## Translations

All strings use `_()` with `%s`-style tokens, so that sentences can be
reordered. The German translation uses the formal "Sie", says "Leiste" for the
panel (as Cinnamon does) and "Durch Kommas getrennte Liste". Regenerate the
`.pot` with `cinnamon-spices-makepot` after changing strings.

## Testing

- `./test-spice -s whisper-scribe@Hafer-Nil` installs the applet as
  `devtest-whisper-scribe@Hafer-Nil`.
- For a repeatable microphone, create a virtual source with `pactl` (null sink
  plus remap source) and play synthesized speech into it.
- When testing, set "Insert the text by" to "Only copying it to the clipboard"
  or stub `_insert`, so nothing is pasted into other windows.

## Credits

The idea and the glossary prompt follow
[opencode-voice-dictation](https://github.com/evious/opencode-voice-dictation)
(MIT, see `files/whisper-scribe@Hafer-Nil/LICENSE-opencode-voice-dictation`).
