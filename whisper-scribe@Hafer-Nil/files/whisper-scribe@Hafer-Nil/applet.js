const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const St = imports.gi.St;
const Util = imports.misc.util;

// GSound (libcanberra) is optional: with it the start and stop sounds follow
// the volume setting, without it they play at the system volume.
let GSound = null;
try {
    imports.gi.versions.GSound = "1.0";
    GSound = imports.gi.GSound;
} catch (e) {
    GSound = null;
}

// Loads a sibling module: Cinnamon 6.8+ has a native importer; older versions
// only offer the CommonJS loader, which is the fallback.
function _module(name) {
    const Extension = imports.ui.extension;
    return Extension.getCurrentExtension ? Extension.getCurrentExtension().imports[name] : require(`./${name}`);
}

const { UUID, FOLDER, modelName } = _module("catalog");
const { delay, findProgram, run, ensureDir, saveText, deleteFile, moveFile, isCancelled } = _module("util");
const { hasRecorder, startRecording, checkRecording } = _module("recorder");
const { WhisperEngine, autoThreads, buildPrompt, COMMON_LANGUAGES } = _module("whisper");

Gettext.bindtextdomain(UUID, GLib.build_filenamev([GLib.get_user_data_dir(), "locale"]));

function _(text) {
    return Gettext.dgettext(UUID, text);
}

// "de_DE.UTF-8@euro" -> "de-DE", the form Intl wants; "" if there is none.
function localeTag(name) {
    const tag = (name || "").split(/[.@]/)[0].replace("_", "-");
    return tag === "C" || tag === "POSIX" ? "en" : tag;
}

const ICONS = {
    idle: "audio-input-microphone-symbolic",
    recording: "media-record-symbolic",
    download: "folder-download-symbolic",
};
// While transcribing, a dot hops from left to right, then all rest a moment:
// numbers of the frames icons/transcribing-N-symbolic.svg, one per DOT_FRAME_MS.
const DOT_FRAMES = [1, 2, 1, 3, 4, 3, 5, 6, 5, 0, 0, 0, 0];
const DOT_FRAME_MS = 100;
const SOUND_LEAD_MS = 300;     // The start sound ends before the microphone opens.
// Between the virtual key presses: under Wayland a key sent in the same main
// loop cycle as Ctrl loses the modifier (seen in Linux Mint 27: Ctrl+V gave "v").
const KEY_GAP_MS = 10;

const HOTKEYS = {
    "kb-dictate": applet => applet._toggleDictation(false),
    "kb-dictate-enter": applet => applet._toggleDictation(true),
    "kb-cancel": applet => applet._cancelDictation(),
};

// Terminals paste with Ctrl+Shift+V, other windows with Ctrl+V. Terminals are
// recognised by the class of their window (lower-case), which stays the same
// whatever the window title says; under Wayland it is the app ID.
const TERMINALS = new Set([
    "gnome-terminal", "gnome-terminal-server", "org.gnome.terminal", "mate-terminal", "xfce4-terminal",
    "tilix", "com.gexperts.tilix", "terminator", "konsole", "org.kde.konsole", "kitty", "alacritty",
    "org.wezfurlong.wezterm", "com.mitchellh.ghostty", "guake", "tilda", "sakura", "lxterminal",
    "qterminal", "terminology", "kgx", "org.gnome.console", "ptyxis", "org.gnome.ptyxis", "foot",
    "org.x.velocitty",
]);

const RECENT_LANGUAGES = 5;      // Shown in the menu,
const STORED_LANGUAGES = 10;     // remembered: some may not be offered by the selected model.
const SETTINGS_PAGE_DICTATION = 0;  // Its "Status" section shows what is missing.

function focusIsTerminal() {
    const win = global.display.focus_window;
    return Boolean(win) && [win.get_wm_class(), win.get_wm_class_instance()]
        .some(name => name && TERMINALS.has(name.toLowerCase()));
}

function formatTime(seconds) {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// Marks the selected entry of a list. Cinnamon draws the dot as a toggle button
// of its own: a click right on it would only toggle the dot, so clicks go
// through to the menu item instead.
function setSelectedDot(item, selected) {
    item.setOrnament(PopupMenu.OrnamentType.DOT, selected);
    item._ornament.child.reactive = false;
}

// One dictation, from the click to the inserted text. It runs through the
// phases "checking" (is the setup complete?), "starting" (start sound,
// opening the microphone), "recording" and "transcribing". A stop or a cancel
// may come in any phase: they only set a signal here, and the dictation acts
// on it at its next step.
class Dictation {
    constructor(phase) {
        this.phase = phase;
        this.startTime = 0;            // Of the phase "starting" or "recording".
        this.stopAsked = false;
        this.pressEnter = false;
        this.cancellable = new Gio.Cancellable();
        this.cancelled = new Promise(resolve => this.cancellable.connect(() => resolve()));
        this.stopped = new Promise(resolve => {
            this._resolveStop = resolve;
        });
    }

    get isCancelled() {
        return this.cancellable.is_cancelled();
    }

    // Whether the microphone is (about to be) open.
    get listening() {
        return this.phase === "starting" || this.phase === "recording";
    }

    stop(pressEnter) {
        if (this.stopAsked || !this.listening)
            return;
        this.stopAsked = true;
        this.pressEnter = pressEnter;
        this._resolveStop();
    }

    cancel() {
        this.cancellable.cancel();
    }
}

class WhisperScribeApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._dictation = null;        // The running Dictation, if any.
        this._serverStale = false;     // A setting changed while a dictation ran.
        this._languageCodes = this._loadLanguageCodes(metadata.path);   // By the numbers of whisper.cpp.
        this._unloadId = 0;
        this._job = null;             // The running download { model, percent } or installation {}
        this._jobCancellable = null;
        this._jobSaved = Promise.resolve();
        this._lastFailed = null;
        this._keyboard = null;
        this._source = null;
        this._destroyed = false;

        const dataDir = GLib.build_filenamev([GLib.get_user_data_dir(), FOLDER]);
        this._cacheDir = ensureDir(GLib.build_filenamev([GLib.get_user_cache_dir(), FOLDER]));
        this._jobFile = GLib.build_filenamev([this._cacheDir, "job.json"]);
        this._engine = new WhisperEngine(dataDir, this._cacheDir);

        // metadata.uuid differs from UUID for development copies (devtest-…).
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this._iconsDir = GLib.build_filenamev([metadata.path, "icons"]);
        this._soundsDir = GLib.build_filenamev([metadata.path, "sounds"]);
        this._soundContext = this._createSoundContext();
        this._notReadyIcon = GLib.build_filenamev([this._iconsDir, "whisper-scribe-not-ready-symbolic.svg"]);
        this._dotsId = 0;
        this._dotsFrame = 0;
        this._ready = true;            // Whether the setup is complete.
        this._gpuProbing = false;
        // Whether the GPU test is due: at start, after an installation and when
        // the settings window opens, as only these can change its answer.
        this._gpuTestDue = true;
        this._gpuCancellable = new Gio.Cancellable();
        for (const key of Object.keys(HOTKEYS))
            this.settings.connect(`changed::${key}`, () => this._bindHotkey(key));
        this.settings.connect("changed::threads", () => this._stopServerWhenIdle());
        this.settings.connect("changed::model", () => {
            this._stopServerWhenIdle();
            this._refreshSetup();
        });
        this.settings.connect("changed::keep-model", () => this._stopServerWhenIdle());
        this.settings.connect("changed::use-gpu", () => this._stopServerWhenIdle());
        this.settings.connect("changed::language", () => this._rememberLanguage(this._get("language")));

        // A left click dictates; the right-click menu holds everything else,
        // above Cinnamon's own About, Configure and Remove items.
        this.menu = new PopupMenu.PopupMenuSection();
        this._applet_context_menu.addMenuItem(this.menu);
        this._applet_context_menu.connect("open-state-changed", (menu, open) => {
            if (open) {
                this._buildMenu();
                this._refreshSetup();
            }
        });

        for (const key of Object.keys(HOTKEYS))
            this._bindHotkey(key);
        this._setJob(null);
    }

    _get(key) {
        return this.settings.getValue(key);
    }

    // Writes a setting only if its value changes: the setup refresh runs often,
    // and every write rewrites the settings file and reloads the settings window.
    _setIfChanged(key, value) {
        if (JSON.stringify(this._get(key)) !== JSON.stringify(value))
            this.settings.setValue(key, value);
    }

    // ---- Panel and notifications --------------------------------------

    // What the panel shows: "idle", "recording" or "processing". A stop shows
    // at once, even while the microphone is still opening.
    _displayState() {
        const d = this._dictation;
        if (!d || d.phase === "checking")
            return "idle";
        return d.phase === "transcribing" || d.stopAsked ? "processing" : "recording";
    }

    _updateUi() {
        if (this._destroyed)
            return;
        const state = this._displayState();
        let icon = ICONS.idle;
        let iconFile = null;           // An icon of this applet instead of the theme.
        let tooltip = _("Click to dictate, right-click for the menu");
        let label = "";
        this._animateDots(state === "processing");
        if (state === "recording") {
            icon = ICONS.recording;
            const seconds = Math.floor((GLib.get_monotonic_time() - this._dictation.startTime) / 1e6);
            if (this._get("show-timer"))
                label = formatTime(seconds);
            tooltip = _("Listening… click to stop");
        } else if (state === "processing") {
            iconFile = this._dotsFile();
            tooltip = _("Transcribing…");
        } else if (this._job) {
            icon = ICONS.download;
            tooltip = this._job.model
                ? _("Downloading %s: %d%%").format(modelName(this._job.model), this._job.percent)
                : _("Installing whisper.cpp…");
        } else if (!this._ready) {
            iconFile = this._notReadyIcon;
            tooltip = _("The setup is not complete. Click to open the settings.");
        }
        if (iconFile)
            this.set_applet_icon_symbolic_path(iconFile);
        else
            this.set_applet_icon_symbolic_name(icon);
        this.set_applet_label(label);
        this.hide_applet_label(label === "");
        this.set_applet_tooltip(tooltip);
        this.actor.style = state === "recording" ? "color: #e01b24;" : null;
    }

    // A GSound context for sounds with their own volume, or null without GSound.
    _createSoundContext() {
        if (!GSound)
            return null;
        try {
            const context = new GSound.Context();
            context.init(null);
            return context;
        } catch (e) {
            return null;
        }
    }

    _playSound(name) {
        if (!this._get("play-sounds"))
            return;
        const file = GLib.build_filenamev([this._soundsDir, `${name}.ogg`]);
        const fallback = () => Main.soundManager.playSoundFile(0, file);
        if (!this._soundContext)
            return fallback();
        const percent = this._get("sound-volume");
        if (percent <= 0)
            return;
        // canberra takes the volume in decibels (0 dB is the full volume) as
        // text and reads it in the current locale: a decimal point fails where
        // the decimal separator is a comma, so only whole decibels are safe.
        const decibels = Math.round(20 * Math.log10(percent / 100));
        this._soundContext.play_full({
            "media.filename": file,
            "media.role": "event",
            "canberra.volume": String(decibels),
        }, null, (context, result) => {
            try {
                context.play_full_finish(result);
            } catch (e) {
                fallback();
            }
        });
    }

    _dotsFile() {
        return GLib.build_filenamev([this._iconsDir, `transcribing-${DOT_FRAMES[this._dotsFrame]}-symbolic.svg`]);
    }

    _animateDots(on) {
        if (on && !this._dotsId) {
            this._dotsFrame = 0;
            this._dotsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DOT_FRAME_MS, () => {
                this._dotsFrame = (this._dotsFrame + 1) % DOT_FRAMES.length;
                this.set_applet_icon_symbolic_path(this._dotsFile());
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!on && this._dotsId) {
            GLib.source_remove(this._dotsId);
            this._dotsId = 0;
        }
    }

    _notify(title, body = "", transient = true) {
        if (this._destroyed)
            return;
        if (!this._source) {
            this._source = new MessageTray.Source(_("Whisper Scribe"));
            this._source.createNotificationIcon = () => new St.Icon({
                icon_name: ICONS.idle, icon_type: St.IconType.SYMBOLIC, icon_size: this._source.ICON_SIZE,
            });
            this._source._setSummaryIcon(this._source.createNotificationIcon());
            this._source.connect("destroy", () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        const notification = new MessageTray.Notification(this._source, title, body);
        notification.setTransient(transient);
        this._source.notify(notification);
    }

    _notifyError(title, error) {
        global.logError(`[${UUID}] ${title}: ${error && error.stack ? error.stack : error}`);
        this._notify(title, this._describeError(error), false);
    }

    _describeError(error) {
        const message = error && error.message ? error.message : String(error);
        switch (message) {
        case "NO_AUDIO":
            return _("No audio was recorded. Check the microphone and the input level.");
        case "NO_RECORDER":
            return _("No recording program was found. Install pipewire-bin.");
        case "NO_DOWNLOADER":
            return _("Downloads need curl or wget. Install one of them, for example with \"sudo apt install curl\".");
        case "NOT_OFFERED":
            return _("This model is no longer offered for download. Try another model.");
        case "NO_MODEL":
            return _("The selected model is not downloaded. The \"Status\" section of the settings offers the download.");
        case "NO_ENGINE":
            return _("whisper.cpp is not installed. The \"Status\" section of the settings offers the installation.");
        default:
            return message;
        }
    }

    // ---- Menu -----------------------------------------------------------

    _buildMenu() {
        this.menu.removeAll();

        const state = this._displayState();
        if (state === "recording") {
            this._addItem(_("Stop and insert"), "media-playback-stop-symbolic", () => this._stopDictation(false));
            this._addItem(_("Stop, insert and press Enter"), "mail-send-symbolic", () => this._stopDictation(true));
            this._addItem(_("Cancel dictation"), "process-stop-symbolic", () => this._cancelDictation());
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        } else if (state === "processing") {
            this._addItem(_("Cancel transcription"), "process-stop-symbolic", () => this._cancelDictation());
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        this._buildLanguageMenu();

        if (this._jobCancellable) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this._addItem(_("Cancel download"), "process-stop-symbolic", () => this.onCancelDownloadClicked());
        }

        if (this._lastFailed && !this._dictation) {
            this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            this._addItem(_("Retry last recording"), "view-refresh-symbolic", () => this._retryLastRecording());
        }
    }

    // A submenu with an icon in front, like the other items of the menu.
    _subMenuItem(text, icon) {
        const sub = new PopupMenu.PopupSubMenuMenuItem(text);
        sub.addActor(new St.Icon({ style_class: "popup-menu-icon", icon_name: icon, icon_type: St.IconType.SYMBOLIC }),
            { span: 0, position: 0 });
        return sub;
    }

    _addItem(text, icon, callback, menu = this.menu) {
        const item = new PopupMenu.PopupIconMenuItem(text, icon, St.IconType.SYMBOLIC);
        item.connect("activate", callback);
        menu.addMenuItem(item);
    }

    // Automatic, the recently used languages and a way to all others.
    _buildLanguageMenu() {
        const current = this._get("language");
        const names = this._languageNames();
        const name = code => names[code] || code;
        const sub = this._subMenuItem(_("Dictation language: %s").format(name(current)), "xsi-chat-message-new-symbolic");
        for (const code of ["auto", ...this._recentLanguages()]) {
            const item = new PopupMenu.PopupMenuItem(name(code));
            setSelectedDot(item, code === current);
            item.connect("activate", () => {
                // setValue() emits no "changed::" signal, so remember it here.
                this.settings.setValue("language", code);
                this._rememberLanguage(code);
            });
            sub.menu.addMenuItem(item);
        }
        sub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._addItem(_("More languages…"), "preferences-desktop-locale-symbolic",
            () => this.configureApplet(), sub.menu);
        this.menu.addMenuItem(sub);
    }

    // The offered languages, { code: name } in the order of the setting
    // "language-options" (see _updateLanguages), "auto" first.
    _languageNames() {
        return Object.fromEntries(this._get("language-options") || []);
    }

    // languages.json lists the codes of whisper.cpp's language table by number.
    _loadLanguageCodes(directory) {
        try {
            const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([directory, "languages.json"]));
            return JSON.parse(new TextDecoder().decode(bytes));
        } catch (e) {
            global.logError(`${UUID}: languages.json: ${e}`);
            return [];
        }
    }

    // Names of the languages in the language of the desktop, from the system's
    // own data; the code itself if the system does not know it.
    _languageNameFunction() {
        const locale = localeTag(GLib.get_language_names()[0]) || "en";
        let names = null;
        try {
            names = new Intl.DisplayNames([locale], { type: "language" });
        } catch (e) {
            global.logError(`${UUID}: language names: ${e}`);
        }
        return { locale, name: code => (names && names.of(code)) || code };
    }

    // Fills the setting "language-options", which the settings window and the
    // menu show: "Automatic" and the languages of the selected model, sorted by
    // their names in the language of the desktop. When the model changes and
    // no longer knows the chosen language, the language goes back to Automatic;
    // but only if the model's languages are really known, not just assumed.
    async _updateLanguages() {
        const model = this._get("model");
        const known = await this._engine.languageCount(model);
        if (this._destroyed || model !== this._get("model"))
            return;
        const { locale, name } = this._languageNameFunction();
        const languages = this._languageCodes.slice(0, known === null ? COMMON_LANGUAGES : known)
            .map(code => [code, name(code)])
            .sort((a, b) => a[1].localeCompare(b[1], locale));
        const options = [["auto", _("Automatic")], ...languages];
        this._setIfChanged("language-options", options);

        const current = this._get("language");
        if (known !== null && languages.length > 0 && current !== "auto"
                && !languages.some(([code]) => code === current)) {
            this.settings.setValue("language", "auto");
            this._notify(_("Language set to Automatic"),
                _("The model %s does not know the language %s.").format(modelName(model), name(current)));
        }
    }

    // The last chosen languages that the selected model knows; at first the
    // languages of the desktop and of the regional formats, and English.
    _recentLanguages() {
        const names = this._languageNames();
        const offered = code => code in names;
        let recent = (this._get("recent-languages") || []).filter(offered);
        if (recent.length === 0) {
            const locales = [GLib.get_language_names()[0], GLib.getenv("LC_TIME"), GLib.getenv("LC_NUMERIC")];
            const codes = locales.map(localeTag).filter(Boolean).map(tag => tag.split("-")[0]);
            recent = [...new Set([...codes, "en"])].filter(offered);
        }
        const current = this._get("language");
        if (current !== "auto" && !recent.includes(current))
            recent.unshift(current);
        return recent.slice(0, RECENT_LANGUAGES);
    }

    // Remembers more languages than the menu shows, so that those which the
    // selected model lacks come back with a model that knows them.
    _rememberLanguage(code) {
        if (code === "auto")
            return;
        const stored = this._get("recent-languages") || [];
        const recent = (stored.length > 0 ? stored : this._recentLanguages()).filter(c => c !== code);
        this.settings.setValue("recent-languages", [code, ...recent].slice(0, STORED_LANGUAGES));
    }

    // ---- Hotkeys --------------------------------------------------------

    _bindHotkey(key) {
        const id = `${UUID}-${key}`;
        Main.keybindingManager.removeHotKey(id);
        const value = this._get(key);
        if (value)
            Main.keybindingManager.addHotKey(id, value, () => HOTKEYS[key](this));
    }

    // ---- Dictation ------------------------------------------------------

    on_applet_clicked() {
        this._toggleDictation(false);
    }

    // A click or the hotkey starts a dictation, or stops the one that listens.
    _toggleDictation(pressEnter) {
        if (this._dictation)
            this._stopDictation(pressEnter);
        else
            this._startDictation();
    }

    // Ends the recording and transcribes it. Asked while the microphone is
    // still opening, the recording stops as soon as it runs.
    _stopDictation(pressEnter) {
        if (this._dictation) {
            this._dictation.stop(pressEnter);
            this._updateUi();
        }
    }

    // Cancels the dictation in any phase. The panel is free for the next one
    // at once; the cancelled dictation only cleans up.
    _cancelDictation() {
        const d = this._dictation;
        if (!d)
            return;
        d.cancel();
        if (d.listening)
            this._playSound("recording-stop");
        // The server goes on with a cancelled transcription and would make
        // the next dictation wait for it; it loads again at the next one.
        if (d.phase === "transcribing")
            this._engine.stopServer();
        this._endDictation(d);
    }

    _startDictation() {
        const d = new Dictation("checking");
        this._runDictation(d, () => this._dictate(d));
    }

    _retryLastRecording() {
        if (!this._lastFailed || this._dictation)
            return;
        const d = new Dictation("transcribing");
        this._runDictation(d, () => this._transcribeAndInsert(d, this._lastFailed));
    }

    // Runs one dictation. Every dictation ends here, however it ended.
    async _runDictation(d, steps) {
        this._dictation = d;
        this._clearUnload();
        this._updateUi();
        try {
            await steps();
        } catch (e) {
            if (!d.isCancelled)
                this._notifyError(_("Dictation failed"), e);
        } finally {
            this._endDictation(d);
        }
    }

    // Frees the panel for the next dictation. The model is unloaded only
    // after an idle time, however the dictation ended.
    _endDictation(d) {
        if (this._dictation !== d)
            return;
        this._dictation = null;
        if (this._serverStale) {
            this._serverStale = false;
            this._engine.stopServer();
        }
        this._scheduleUnload();
        this._updateUi();
    }

    // A changed model, thread count or keep time applies to the next load of
    // the model. A running dictation may be using the server, so it finishes first.
    _stopServerWhenIdle() {
        if (this._dictation)
            this._serverStale = true;
        else
            this._engine.stopServer();
    }

    // The steps of a dictation, from the check to the inserted text. After
    // every wait, a cancel ends it.
    async _dictate(d) {
        // Check before recording, so nobody dictates into the void.
        this._ready = await this._isReady();
        if (d.isCancelled)
            return;
        if (!this._ready) {
            // The Status section of the settings shows what is missing.
            this.configureApplet(SETTINGS_PAGE_DICTATION);
            return;
        }

        d.phase = "starting";
        d.startTime = GLib.get_monotonic_time();
        this._updateUi();
        this._warmUpEngine(d);
        if (this._get("play-sounds")) {
            this._playSound("recording-start");
            // Only a cancel cuts this short: a stop still records a moment,
            // and the recording must not catch the start sound.
            await Promise.race([delay(SOUND_LEAD_MS), d.cancelled]);
            if (d.isCancelled)
                return;
        }

        const file = GLib.build_filenamev([this._cacheDir, `dictation-${Date.now()}.wav`]);
        let recording;
        try {
            recording = await startRecording(file);
        } catch (e) {
            if (!d.isCancelled)
                this._notifyError(_("Could not open the microphone"), e);
            return;
        }
        if (d.isCancelled) {
            await recording.cancel();
            return;
        }

        d.phase = "recording";
        d.startTime = GLib.get_monotonic_time();
        this._updateUi();
        const timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            if ((GLib.get_monotonic_time() - d.startTime) / 1e6 >= this._get("max-seconds"))
                d.stop(false);
            this._updateUi();
            return GLib.SOURCE_CONTINUE;
        });
        // Until a stop or a cancel, or the recorder ends by itself.
        await Promise.race([d.stopped, d.cancelled, recording.exited]);
        GLib.source_remove(timerId);
        if (d.isCancelled) {
            await recording.cancel();
            return;
        }

        d.phase = "transcribing";
        this._updateUi();
        let wav;
        try {
            wav = await recording.stop();
        } finally {
            this._playSound("recording-stop");
        }
        // Skip Whisper for a recording without speech: it would take seconds
        // and then often make up text. Only a microphone that delivers no
        // signal at all (muted) gets a hint; an accidental click needs none.
        const sound = await checkRecording(wav).catch(() => "speech");
        if (d.isCancelled || sound !== "speech") {
            await deleteFile(wav);
            if (sound === "silent" && !d.isCancelled)
                this._notify(_("The microphone delivered no sound"),
                    _("It may be muted. Check it in the microphone settings."));
            return;
        }
        await this._transcribeAndInsert(d, wav);
    }

    // Starts whisper-server while the user speaks, so the model is ready.
    async _warmUpEngine(d) {
        try {
            const options = await this._engineOptions();
            if (options.keepLoaded && !d.isCancelled)
                await this._engine.ensureServer(options);
        } catch (e) {
            // The transcription reports the problem.
        }
    }

    async _engineOptions() {
        const binaries = await this._engine.findBinaries();
        return {
            binaries,
            model: this._get("model"),
            threads: this._get("threads") || autoThreads(),
            gpu: this._get("gpu-available") && this._get("use-gpu"),
            keepLoaded: this._get("keep-model") !== 0 && Boolean(binaries.server),
            language: this._get("language"),
            beamSize: this._get("accuracy"),
            prompt: buildPrompt(this._get("terms")),
        };
    }

    // Whether whisper.cpp, the model and a recording program are there; the
    // programs found, if the caller has them already.
    async _isReady(binaries = null) {
        const { server, cli } = binaries || await this._engine.findBinaries();
        return Boolean(server || cli) && await this._engine.hasModel(this._get("model")) && await hasRecorder();
    }

    async _transcribeAndInsert(d, wav) {
        let text;
        try {
            text = await this._engine.transcribe(wav, await this._engineOptions(), d.cancellable);
        } catch (e) {
            if (d.isCancelled) {
                // A cancelled retry keeps the recording for the next try.
                if (wav !== this._lastFailed)
                    await deleteFile(wav);
            } else {
                await this._keepFailedRecording(wav);
                this._notifyError(_("Transcription failed"), e);
            }
            return;
        }
        await deleteFile(wav);
        if (this._lastFailed === wav)
            this._lastFailed = null;
        if (!text || d.isCancelled)
            return;
        try {
            await this._insert(text, d.pressEnter);
        } catch (e) {
            // The recording is deleted already: keep the text at least.
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
            this._notifyError(_("Dictation failed"), e);
            this._notify(_("Copied to the clipboard"), text);
            return;
        }
        if (this._get("notify-text"))
            this._notify(_("Dictation inserted"), text);
    }

    // Keeps the most recent failed recording so it can be retried.
    async _keepFailedRecording(wav) {
        const target = GLib.build_filenamev([this._cacheDir, "last-failed.wav"]);
        try {
            if (wav !== target)
                await moveFile(wav, target);
            this._lastFailed = target;
        } catch (e) {
            await deleteFile(wav);
        }
    }

    _clearUnload() {
        if (this._unloadId) {
            GLib.source_remove(this._unloadId);
            this._unloadId = 0;
        }
    }

    // Unloads the model after the configured idle time.
    _scheduleUnload() {
        this._clearUnload();
        // keep-model: minutes to keep the model loaded, -1 = always, 0 = never.
        const minutes = this._get("keep-model");
        if (this._destroyed || minutes < 0)
            return;
        this._unloadId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, minutes * 60, () => {
            this._unloadId = 0;
            this._engine.stopServer();
            return GLib.SOURCE_REMOVE;
        });
    }

    // ---- Inserting text -------------------------------------------------

    _virtualKeyboard() {
        if (!this._keyboard) {
            // A virtual keyboard (not pointer tracking): it presses Ctrl+V and Enter
            // in the focused window, like Cinnamon's on-screen keyboard does.
            const seat = Clutter.get_default_backend().get_default_seat();
            this._keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        }
        return this._keyboard;
    }

    async _pressKeys(keyvals) {
        const keyboard = this._virtualKeyboard();
        const time = Clutter.get_current_event_time();
        const events = [
            ...keyvals.map(keyval => [keyval, Clutter.KeyState.PRESSED]),
            ...[...keyvals].reverse().map(keyval => [keyval, Clutter.KeyState.RELEASED]),
        ];
        for (const [i, [keyval, state]] of events.entries()) {
            if (i > 0)
                await delay(KEY_GAP_MS);
            keyboard.notify_keyval(time, keyval, state);
        }
    }

    _getClipboard() {
        return new Promise(resolve => St.Clipboard.get_default().get_text(
            St.ClipboardType.CLIPBOARD, (clipboard, text) => resolve(text)));
    }

    async _insert(rawText, pressEnter) {
        const text = this._get("space-before") ? ` ${rawText}` : rawText;
        const mode = this._get("insert-mode");
        const clipboard = St.Clipboard.get_default();
        if (mode === "clipboard") {
            clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
            this._notify(_("Copied to the clipboard"), text);
            return;
        }
        if (mode === "type" && await this._typeText(text)) {
            if (pressEnter) {
                await delay(100);
                await this._pressKeys([Clutter.KEY_Return]);
            }
            return;
        }
        const previous = this._get("restore-clipboard") ? await this._getClipboard() : null;
        clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
        await delay(80);
        await this._pressKeys(focusIsTerminal()
            ? [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_V]
            : [Clutter.KEY_Control_L, Clutter.KEY_v]);
        if (pressEnter) {
            await delay(150);
            await this._pressKeys([Clutter.KEY_Return]);
        }
        if (previous !== null) {
            await delay(700);
            clipboard.set_text(St.ClipboardType.CLIPBOARD, previous);
        }
    }

    // Types with xdotool (X11) or wtype (Wayland); false if neither is usable.
    async _typeText(text) {
        const wayland = GLib.getenv("XDG_SESSION_TYPE") === "wayland";
        const tool = await findProgram(wayland ? "wtype" : "xdotool");
        if (!tool) {
            this._notify(_("Typing is not available"),
                wayland ? _("Install wtype. The text was pasted instead.") : _("Install xdotool. The text was pasted instead."));
            return false;
        }
        return (await run(wayland
            ? [tool, "--", text]
            : [tool, "type", "--clearmodifiers", "--delay", "4", "--", text])).ok;
    }

    // ---- Setup and downloads --------------------------------------------

    // Shows the running download or installation in the panel and, through a
    // small file, in the Status section of the settings window.
    _setJob(job, cancellable = null) {
        this._job = job;
        this._jobCancellable = cancellable;
        this._jobSaved = this._jobSaved.then(() => saveText(this._jobFile, JSON.stringify(job)));
        this._updateUi();
        if (!job)
            this._refreshSetup();
    }

    // Marks the panel icon while the setup is incomplete.
    async _refreshSetup() {
        if (this._destroyed)
            return;
        const binaries = await this._engine.findBinaries();
        this._detectServer(binaries);
        this._detectGpu(binaries);
        this._ready = await this._isReady(binaries);
        this._updateUi();
        this._updateLanguages();
    }

    // Shows the setting "Keep the model loaded" only if there is a whisper-server
    // to keep it in.
    _detectServer({ server }) {
        if (!this._destroyed)
            this._setIfChanged("server-available", Boolean(server));
    }

    // Tests whether whisper.cpp can use a graphics card and shows the setting
    // only if so. A test that is due while another runs waits for the next refresh.
    async _detectGpu(binaries) {
        if (!this._gpuTestDue || this._gpuProbing)
            return;
        this._gpuTestDue = false;
        this._gpuProbing = true;
        try {
            const available = await this._engine.canUseGpu(binaries, this._gpuCancellable);
            if (!this._destroyed)
                this._setIfChanged("gpu-available", available);
        } catch (e) {
            // The program could not be run or took too long: the option keeps its last state.
            if (!isCancelled(e))
                global.logError(e);
        } finally {
            this._gpuProbing = false;
        }
    }

    // ---- Settings buttons -----------------------------------------------

    _jobRunning() {
        if (this._job)
            this._notify(_("Please wait until the running download has finished"));
        return this._job !== null;
    }

    // Called by the settings window when it opens: it shows what the setup has
    // now, for example a GPU backend installed in the meantime.
    onSettingsOpened() {
        this._gpuTestDue = true;
        this._refreshSetup();
    }

    // Installs the whisper.cpp package of the distribution (asks for the password).
    async onInstallEngineClicked() {
        if (this._jobRunning())
            return;
        this._setJob({});
        try {
            await this._engine.installPackage();
            this._notify(_("whisper.cpp was installed"));
        } catch (e) {
            this._notifyError(_("Installation failed"), e);
        } finally {
            this._gpuTestDue = true;
            this._setJob(null);
        }
    }

    async onDownloadModelClicked() {
        if (this._jobRunning())
            return;
        const model = this._get("model");
        const cancellable = new Gio.Cancellable();
        const onProgress = percent => this._setJob({ model, percent }, cancellable);
        onProgress(0);
        try {
            await this._engine.downloadModel(model, onProgress, cancellable);
            this._notify(_("Model %s is ready").format(modelName(model)));
        } catch (e) {
            if (isCancelled(e))
                this._notify(_("Download cancelled"));
            else
                this._notifyError(_("Download failed"), e);
        } finally {
            this._setJob(null);
        }
    }

    onCancelDownloadClicked() {
        if (this._jobCancellable)
            this._jobCancellable.cancel();
    }

    // Deletes the selected model; the server may have it loaded.
    async onDeleteModelClicked() {
        if (this._dictation) {
            this._notify(_("Please wait until the dictation has finished"));
            return;
        }
        this._engine.stopServer();
        await deleteFile(this._engine.modelPath(this._get("model")));
        this._refreshSetup();
    }

    // The applet records from the system's default microphone. The Input page
    // of the Cinnamon sound settings chooses it, shows its level and sets its
    // volume.
    onSoundSettingsClicked() {
        Util.spawn(["cinnamon-settings", "sound", "-t", "input"]);
    }

    // The start and stop sounds are system sounds: their volume is the
    // "Sounds Volume" on the Sounds page of the Cinnamon sound settings.
    onSoundVolumeClicked() {
        Util.spawn(["cinnamon-settings", "sound", "-t", "sounds"]);
    }

    // ---- Lifecycle ------------------------------------------------------

    on_applet_removed_from_panel() {
        this._destroyed = true;
        this._gpuCancellable.cancel();
        this._soundContext = null;
        this._animateDots(false);
        for (const key of Object.keys(HOTKEYS))
            Main.keybindingManager.removeHotKey(`${UUID}-${key}`);
        this._clearUnload();
        if (this._dictation) {
            this._dictation.cancel();     // It cleans up by itself.
            this._dictation = null;
        }
        this.onCancelDownloadClicked();
        this._engine.stopServer();
        if (this._keyboard) {
            this._keyboard.run_dispose();
            this._keyboard = null;
        }
        if (this._source)
            this._source.destroy();
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new WhisperScribeApplet(metadata, orientation, panelHeight, instanceId);
}
