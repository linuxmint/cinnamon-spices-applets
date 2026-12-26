const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Mainloop = imports.mainloop;
const Cairo = imports.cairo;
const ByteArray = imports.byteArray;
const ModalDialog = imports.ui.modalDialog;
const Dialog = imports.ui.dialog;
const CheckBox = imports.ui.checkBox;
const Extension = imports.ui.extension;
const PopupMenu = imports.ui.popupMenu;

const LEGACY_SENSITIVITY = 23;
const DEFAULT_SENSITIVITY = 650;
const LEGACY_BANDS_PER_CHANNEL = 128;

// Relative gains from low to high for the 0.7.x Pulse backend at 23%.
// Its frequency bands shift with the bar count. Interpolate between
// two profiles estimated with test tones and broadband noise at 44.1 kHz.
const LEGACY_EQ_60 = [2.85, 2.45, 1.75, 1.70, 1.45, 1.25, 1.10, 0.90, 0.95, 0.90, 0.80, 0.75];
const LEGACY_EQ_120 = [3.80, 2.40, 1.85, 1.20, 0.95, 0.85, 0.80, 0.85, 0.95, 0.90, 0.80, 0.75];

function legacyEqualizer(bands) {
    const mix = Math.max(0, Math.min(1, (bands - 60) / 60));
    return LEGACY_EQ_60.map((gain, i) => {
        const value = gain + mix * (LEGACY_EQ_120[i] - gain);
        return (i + 1) + ' = ' + value.toFixed(2);
    }).join('\n');
}

function AudioSpectrum(metadata, orientation, panelHeight, instanceId) {
    this._init(metadata, orientation, panelHeight, instanceId);
}

AudioSpectrum.prototype = {
    __proto__: Applet.Applet.prototype,

    _init: function(metadata, orientation, panelHeight, instanceId) {
        Applet.Applet.prototype._init.call(
            this,
            orientation,
            panelHeight,
            instanceId
        );

        this._metadata = metadata;
        this._cavaReady = false;
        this._versionProbe = null;
        this._cavaVersion = null;
        this._cavaMonitors = [];
        this._versionCheckId = null;
        this._compatibilityDialog = null;
        this._legacyCava = false;
        this._cavaRestartInProgress = false;
        this._cavaRestartPending = false;
        this._removed = false;

        // Cinnamon supplies the current panel height when the applet is
        // created. Keep it separately from the requested visualization
        // height so Auto mode can fit different panel sizes.
        this._availablePanelHeight = panelHeight;

        // The visualization manages its own horizontal geometry.
        this.actor.set_style("padding-left: 0px; padding-right: 0px;");

        this._settings = new Settings.AppletSettings(this, this._metadata.uuid, instanceId);

        // Number of EQ bars
        //~ this._barCount = 120;

        this._settings.bind("bar_count", "_barCount", this._onBarCountChanged.bind(this));
        //~ this._sensitivity = DEFAULT_SENSITIVITY;
        this._settings.bind("sensitivity", "_sensitivity", this._onSensitivityChanged.bind(this));

        //~ this._fps = 25;
        this._settings.bind("fps", "_fps", this._onFpsChanged.bind(this));

        //~ this._gravity = 500;
        this._settings.bind("gravity", "_gravity", this._onGravityChanged.bind(this));
        //~ this._skin = "classic";
        this._settings.bind("skin", "_skin", this._onSkinChanged.bind(this));
        //~ this._panelColorMode = "auto";
        this._settings.bind(
            "panel_color_mode",
            "_panelColorMode",
            this._onPanelColorModeChanged.bind(this)
        );

        // Current and target bar heights
        this._bars = new Array(this._barCount).fill(0);
        this._targets = new Array(this._barCount).fill(0);
        this._peaks = new Array(this._barCount).fill(0);
        this._peakHoldUntil = new Array(this._barCount).fill(0);

        // Width is calculated automatically from the visualization geometry.
        this._width = 1;
        //~ this._barWidth = 4;
        this._settings.bind("bar_width", "_barWidth", this._onBarWidthChanged.bind(this));
        //~ this._separator = 0.8;
        this._settings.bind("separator", "_separator", this._onSeparatorChanged.bind(this));
        //~ this._heightMode = "auto";
        this._settings.bind(
            "height_mode",
            "_heightMode",
            this._onHeightChanged.bind(this)
        );

        //~ this._height = 24;
        this._settings.bind(
            "height",
            "_height",
            this._onHeightChanged.bind(this)
        );

        //~ this._verticalAlignment = "center";
        this._settings.bind(
            "vertical_alignment",
            "_verticalAlignment",
            this._onHeightChanged.bind(this)
        );

        //~ this._peakHold = 500;
        this._settings.bind(
            "peak_hold",
            "_peakHold",
            this._onPeakHoldChanged.bind(this)
        );

        this.actor.set_width(this._width);

        // Draw the visualization. Height is applied after the drawing
        // area exists so Auto and Manual modes use the same code path.
        this._drawingArea = new St.DrawingArea({
            width: this._width,
            height: 1
        });

        this._updateWidth();
        this._updateHeight();

        this._drawingArea.connect(
            'repaint',
            this._draw.bind(this)
        );

        this.actor.add_actor(this._drawingArea);

        this._process = null;
        this._stream = null;
        this._animationId = null;

        this._watchCava();
        this._detectCava();
        this._animate();
    },

    _watchCava: function() {
        // A new installation may take precedence over /usr/bin/cava in PATH.
        // Watch only files named "cava", using the same search path as Gio.Subprocess.
        const directories = new Set((GLib.getenv('PATH') || '').split(':'));
        for (const directory of directories) {
            if (!GLib.path_is_absolute(directory))
                continue;
            try {
                const file = Gio.File.new_for_path(GLib.build_filenamev([directory, 'cava']));
                const monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
                const signal = monitor.connect('changed', () => this._scheduleVersionCheck());
                this._cavaMonitors.push({ monitor, signal });
            } catch (e) {
                global.logError('Audio Spectrum: could not monitor ' + directory + '/cava: ' + e);
            }
        }
    },

    _scheduleVersionCheck: function(retries = 2) {
        if (this._removed)
            return;

        // Package managers can delete, replace and chmod the file in one update.
        if (this._versionCheckId)
            Mainloop.source_remove(this._versionCheckId);
        this._versionCheckId = Mainloop.timeout_add(2000, () => {
            if (this._versionProbe && !this._removed)
                return GLib.SOURCE_CONTINUE;
            this._versionCheckId = null;
            if (!this._removed)
                this._detectCava(retries);
            return GLib.SOURCE_REMOVE;
        });
    },

    _detectCava: function(retries = 0) {
        const applyVersion = version => {
            if (!version && retries > 0 && !this._versionCheckId) {
                this._scheduleVersionCheck(retries - 1);
                return;
            }
            this._configureCava(version);
        };
        this._probeVersion(['cava', '-v'], output => {
            // CAVA 0.7.4 sets the terminal title even when stdout is a pipe.
            const version = output.replace(/\x1b\]0;[^\x07]*\x07/g, '').trim();
            // Some Debian/Ubuntu builds print just "cava" without a version.
            if (version.toLowerCase() === 'cava' || (output && !version)) {
                this._probeVersion(['dpkg-query', '-W', '-f=${Version}', 'cava'], applyVersion);
            } else {
                applyVersion(version);
            }
        });
    },

    _probeVersion: function(argv, callback) {
        let process;
        try {
            process = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (e) {
            callback('');
            return;
        }

        this._versionProbe = process;
        process.communicate_utf8_async(null, null, (source, result) => {
            let output = '';
            try {
                const [stdout, stderr] = source.communicate_utf8_finish(result).slice(-2);
                if (source.get_successful())
                    output = (stdout || '').trim() || (stderr || '').trim();
            } catch (e) {
                if (!this._removed)
                    global.logError('Audio Spectrum: CAVA version check failed: ' + e);
            }
            this._versionProbe = null;
            if (!this._removed)
                callback(output);
        });
    },

    _configureCava: function(output) {
        const match = output.trim().match(/^(?:cava\s+)?(?:\d+:)?v?((\d+)\.(\d+)(?:\.\d+)?)/i);
        // An update can temporarily leave the executable unavailable.
        // Keep the running process until we can identify its replacement.
        if (this._cavaReady && (!match || match[1] === this._cavaVersion))
            return;

        const previous = this._settings.getValue('cava_profile');
        // CAVA 0.8 introduced the new analysis engine. Only the earlier
        // engine needs the lower sensitivity and the 256-value stereo limit.
        this._legacyCava = match
            ? Number(match[2]) === 0 && Number(match[3]) < 8
            : previous === 'legacy';

        if (match) {
            this._cavaVersion = match[1];
            const profile = this._legacyCava ? 'legacy' : 'modern';
            if (profile !== previous) {
                if (previous === 'legacy' || previous === 'modern') {
                    this._settings.setValue(previous + '_sensitivity', this._sensitivity);
                    const saved = this._settings.getValue(profile + '_sensitivity');
                    this._settings.setValue('sensitivity', saved);
                } else if (this._legacyCava) {
                    // The new EQ changes the gain. Reset once when creating the legacy profile.
                    this._settings.setValue('sensitivity', LEGACY_SENSITIVITY);
                }
                this._settings.setValue('cava_profile', profile);
            }
        }

        this._cavaReady = true;
        this._restartCava();
        if (this._compatibilityDialog && match && Number(match[2]) >= 1)
            this._compatibilityDialog.close();
        if (match && Number(match[2]) === 0 && !this._compatibilityDialog &&
            !this._settings.getValue('hide_cava_notice'))
            this._showCavaNotice(match[1]);
    },

    _showCavaNotice: function(version) {
        const dialog = new ModalDialog.ModalDialog();
        const details = this._("CAVA %s detected. For improved frequency analysis, update to CAVA 1.0 or later when available through your system's package manager.").replace('%s', version);
        const mode = this._legacyCava ? this._("Compatibility mode is active.") : '';
        dialog.contentLayout.add_child(new Dialog.MessageDialogContent({
            title: this._("Audio Spectrum — CAVA compatibility"),
            description: [details, mode].filter(Boolean).join('\n\n')
        }));
        const _hide = new CheckBox.CheckBox(this._("Don't show this message again"), null, true);
        const widget = _hide.actor ?? _hide;
        widget.checked = true;
        dialog.contentLayout.add_child(widget);
        dialog.setButtons([{
            label: this._("OK"),
            default: true,
            action: () => {
                this._settings.setValue('hide_cava_notice', widget.checked);
                dialog.close();
            }
        }]);
        dialog.connect('destroy', () => { this._compatibilityDialog = null; });
        if (dialog.open())
            this._compatibilityDialog = dialog;
        else
            dialog.destroy();
    },

    _onSkinChanged: function() {
        this._updateWidth();
        this._drawingArea.queue_repaint();
    },

    _onPanelColorModeChanged: function() {
        if (this._drawingArea)
            this._drawingArea.queue_repaint();
    },

    _onSensitivityChanged: function() {
        this._restartCava();
    },

    _onFpsChanged: function() {
        this._restartCava();
    },

    _onGravityChanged: function() {
        // Fall speed is consumed directly by the animation loop.
        // No CAVA restart is required.
    },

    _onBarCountChanged: function() {
        this._bars = new Array(this._barCount).fill(0);
        this._targets = new Array(this._barCount).fill(0);
        this._peaks = new Array(this._barCount).fill(0);
        this._peakHoldUntil = new Array(this._barCount).fill(0);

        this._updateWidth();
        this._drawingArea.queue_repaint();
        this._restartCava();
    },

    _restartCava: function() {
        if (this._removed || !this._cavaReady)
            return;

        if (this._cavaRestartInProgress) {
            this._cavaRestartPending = true;
            return;
        }

        this._cavaRestartInProgress = true;
        this._cavaRestartPending = false;

        let templateConfig = GLib.build_filenamev([
            this._metadata.path,
            "cava.conf"
        ]);

        let runtimeConfig = GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            this._metadata.uuid + "-cava.conf"
        ]);

        let templateFile = Gio.File.new_for_path(templateConfig);
        let runtimeFile = Gio.File.new_for_path(runtimeConfig);
        const bands = this._legacyCava
            ? Math.min(this._barCount, LEGACY_BANDS_PER_CHANNEL)
            : this._barCount;
        let rawBarCount = bands * 2;
        let sensitivity = this._sensitivity;
        let fps = this._fps;

        templateFile.load_contents_async(null, (source, result) => {
            try {
                let [, contents] = source.load_contents_finish(result);

                if (this._removed || this._cavaRestartPending) {
                    this._finishCavaRestart();
                    return;
                }

                contents = ByteArray.toString(contents);

                // The parser combines one left- and one right-channel value
                // for every visible bar. Request two raw values per visible
                // bar so both stereo channel halves cover the full spectrum.
                contents = contents.replace(
                    /^bars\s*=\s*\d+/m,
                    "bars = " + rawBarCount
                );
                contents = contents.replace(
                    /^sensitivity\s*=\s*\d+/m,
                    "sensitivity = " + sensitivity
                );
                contents = contents.replace(
                    /^framerate\s*=\s*\d+/m,
                    "framerate = " + fps
                );
                if (this._legacyCava) {
                    // Balance the bands before CAVA clips its raw output to 100.
                    contents = contents.replace(
                        /^\[eq\]\s*\n(?:\d+\s*=[^\n]*\n?)+/m,
                        '[eq]\n' + legacyEqualizer(bands) + '\n'
                    );
                }

                let bytes = new GLib.Bytes(
                    ByteArray.fromString(contents)
                );

                runtimeFile.replace_contents_async(
                    bytes,
                    null,
                    false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION,
                    null,
                    (source, result) => {
                        try {
                            source.replace_contents_finish(result);

                            if (this._removed || this._cavaRestartPending) {
                                this._finishCavaRestart();
                                return;
                            }

                            if (this._process) {
                                try {
                                    this._process.force_exit();
                                } catch (e) {
                                }

                                this._process = null;
                            }

                            this._stream = null;
                            this._startCava(runtimeConfig);
                            this._finishCavaRestart();

                        } catch (e) {
                            global.logError(
                                "Audio Spectrum: could not update CAVA: " + e
                            );
                            this._finishCavaRestart();
                        }
                    }
                );

            } catch (e) {
                global.logError(
                    "Audio Spectrum: could not update CAVA: " + e
                );
                this._finishCavaRestart();
            }
        });
    },

    _finishCavaRestart: function() {
        this._cavaRestartInProgress = false;

        if (this._removed)
            return;

        if (this._cavaRestartPending) {
            this._cavaRestartPending = false;
            this._restartCava();
        }
    },

    _onHeightChanged: function() {
        this._updateHeight();
    },

    _updateHeight: function() {
        if (!this._drawingArea)
            return;

        let panelHeight = Math.max(
            1,
            Math.round(Number(this._availablePanelHeight) || 24)
        );

        let requestedHeight = Math.max(
            1,
            Math.round(Number(this._height) || 24)
        );

        // Auto fills the panel's available applet height.
        // Manual never grows beyond the panel.
        let visualHeight =
            this._heightMode === "manual"
                ? Math.min(requestedHeight, panelHeight)
                : panelHeight;

        visualHeight = Math.max(1, visualHeight);

        // Keep the Cinnamon actor and DrawingArea at the panel's full
        // allocated height. Only the visualization itself is constrained.
        // This avoids fighting Cinnamon's panel layout.
        this._visualHeight = visualHeight;

        if (this._verticalAlignment === "bottom") {
            this._visualY = panelHeight - visualHeight;
        } else if (this._verticalAlignment === "center") {
            this._visualY = Math.floor(
                (panelHeight - visualHeight) / 2
            );
        } else {
            this._visualY = 0;
        }

        this._visualY = Math.max(0, this._visualY);

        this.actor.set_height(panelHeight);
        this._drawingArea.set_height(panelHeight);

        this.actor.queue_relayout();
        this._drawingArea.queue_relayout();
        this._drawingArea.queue_repaint();
    },

    _onBarWidthChanged: function() {
        this._updateWidth();
        this._drawingArea.queue_repaint();
    },

    _onSeparatorChanged: function() {
        this._updateWidth();
        this._drawingArea.queue_repaint();
    },

    _onPeakHoldChanged: function() {
        this._drawingArea.queue_repaint();
    },

    _restoreDefaultSettings: function() {
        const defaults = {
            bar_count: 60,
            sensitivity: this._legacyCava ? LEGACY_SENSITIVITY : DEFAULT_SENSITIVITY,
            legacy_sensitivity: LEGACY_SENSITIVITY,
            modern_sensitivity: DEFAULT_SENSITIVITY,
            bar_width: 4,
            height_mode: "auto",
            height: 24,
            vertical_alignment: "center",
            separator: 0.8,
            skin: "classic",
            panel_color_mode: "auto",
            fps: "25",
            gravity: 500,
            peak_hold: 0
        };

        for (let key in defaults) {
            this._settings.setValue(
                key,
                defaults[key]
            );
        }

        // Recalculate final geometry after all settings have been
        // restored. Individual setting callbacks may run while other
        // settings still contain their previous values.
        this._onBarCountChanged();
        this._updateHeight();

        if (this._drawingArea)
            this._drawingArea.queue_repaint();
    },

    _refreshDisplay: function() {
        Extension.reloadExtension(this._metadata.uuid, Extension.Type.APPLET);
    },

    _init_context_menu: function() {
        if (this.refresh_display_item == null) {
            this.refresh_display_item = new PopupMenu.PopupIconMenuItem(
                this._("Refresh Display"),
                "restart",
                St.IconType.SYMBOLIC);
            this.refresh_display_item.connect("activate", this._refreshDisplay.bind(this));
            this._applet_context_menu.addMenuItem(this.refresh_display_item, 0);
            this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem(), 1);
        }
    },

    _updateWidth: function() {
        let count = Math.max(1, this._barCount);
        let width;

        if (this._skin === "classicneon") {
            // Classic Neon: 1 px core with 3 px pitch.
            width = 3 * (count - 1) + 1;
        } else if (this._skin === "fire" || this._skin === "spectrum") {
            let barWidth = Math.max(2, this._barWidth);
            let gap = Math.max(0, this._separator);
            width = barWidth * count + gap * (count - 1);
        } else {
            let barWidth = this._barWidth;
            let gap = this._separator;
            width = barWidth * count + gap * (count - 1);
        }

        this._width = Math.max(1, Math.ceil(width));

        if (this.actor)
            this.actor.set_width(this._width);

        if (this._drawingArea)
            this._drawingArea.set_width(this._width);
    },

    _startCava: function(config) {
        try {
            this._process = Gio.Subprocess.new(
                ['cava', '-p', config],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );

            this._stream = new Gio.DataInputStream({
                base_stream: this._process.get_stdout_pipe()
            });

            this._readLine(this._stream);

        } catch (e) {
            global.logError(
                'Audio Spectrum: could not start CAVA: ' + e
            );
        }
    },

    _readLine: function(activeStream) {
        if (
            !activeStream ||
            activeStream !== this._stream ||
            this._removed
        )
            return;

        activeStream.read_line_async(
            GLib.PRIORITY_DEFAULT,
            null,
            (stream, result) => {
                try {
                    let data = stream.read_line_finish_utf8(result);

                    // A callback from a stopped CAVA process may finish
                    // after a replacement process has already created a
                    // new stream. Never continue reading on that new stream
                    // from the stale callback.
                    if (
                        stream !== this._stream ||
                        this._removed
                    )
                        return;

                    let line = data[0];

                    if (line !== null && line !== undefined) {
                        if (line.length > 0)
                            this._parse(line);

                        this._readLine(stream);
                    }

                } catch (e) {
                    if (
                        stream === this._stream &&
                        !this._removed
                    ) {
                        global.logError(
                            'Audio Spectrum: error reading from CAVA: ' + e
                        );
                    }
                }
            }
        );
    },

    _parse: function(line) {
        let values = line
            .toString()
            .trim()
            .split(';')
            .map(Number);

        // CAVA outputs stereo spectrum data as:
        // left-channel bands followed by right-channel bands.
        //
        // Combine corresponding frequency bands only AFTER
        // CAVA has analysed each channel separately. Using the
        // stronger magnitude prevents opposite-polarity stereo
        // signals from cancelling each other.
        let channelBars = Math.floor(values.length / 2);
        if (channelBars === 0)
            return;

        for (let i = 0; i < this._barCount; i++) {
            // Stretch the available bands across the panel on older CAVA.
            const band = channelBars < this._barCount
                ? Math.floor(i * channelBars / this._barCount)
                : i;
            // CAVA stereo output is mirrored:
            // left channel runs high -> low, right runs low -> high.
            // Reverse the left half so corresponding frequencies align.
            let left = values[channelBars - 1 - band];
            let right = values[channelBars + band];

            if (!isNaN(left) || !isNaN(right)) {
                if (isNaN(left))
                    left = 0;

                if (isNaN(right))
                    right = 0;

                let value = Math.max(left, right);

                this._targets[i] = Math.max(
                    0,
                    Math.min(100, value)
                );
            }
        }
    },

    _animate: function() {
        for (let i = 0; i < this._barCount; i++) {
            let current = this._bars[i];
            let target = this._targets[i];

            // Mild dynamic curve lifts quieter bands without
            // changing the maximum level.
            target = Math.pow(target / 100, 0.90) * 100;

            // Smooth bar movement while keeping transients responsive.
            // Attack stays fixed across the full range of fall speeds.
            let smoothing;

            if (target > current) {
                // Fast attack is independent of Fall speed.
                smoothing = 0.65;
            } else {
                // Fall speed controls only downward movement.
                // 400 preserves the previous 0.30 behaviour.
                smoothing = Math.min(
                    0.95,
                    Math.max(0.02, 0.30 * (this._gravity / 400))
                );
            }

            this._bars[i] = current + (target - current) * smoothing;

            // Snap fully to silence once the decaying value is visually
            // negligible. Exponential smoothing otherwise approaches zero
            // forever without actually reaching it.
            if (target === 0 && this._bars[i] < 0.5)
                this._bars[i] = 0;

            // Peak hold: hold the peak for 0.5 seconds
            if (target > this._peaks[i]) {
                this._peaks[i] = target;

                if (this._peakHold > 0) {
                    this._peakHoldUntil[i] =
                        Date.now() + this._peakHold;
                } else {
                    this._peaks[i] = 0;
                }
            } else if (Date.now() > this._peakHoldUntil[i]) {
                // Let the peak marker fall slowly after the hold time
                this._peaks[i] = Math.max(
                    0,
                    this._peaks[i] - 2
                );
            }
        }

        this._drawingArea.queue_repaint();

        this._animationId = Mainloop.timeout_add(
            20,
            this._animate.bind(this)
        );
    },

    _isLightPanel: function() {
        // Applets are normally transparent, so walk up the actor tree until
        // Cinnamon's panel actor supplies a visible background color.
        let actor = this.actor;

        for (let depth = 0; actor && depth < 8; depth++) {
            try {
                let color = actor.get_theme_node().get_background_color();

                if (color && color.alpha >= 32) {
                    // Perceived luminance; 160 keeps medium-grey themes in
                    // the dark-theme palette and switches genuinely light
                    // panels to darker inactive cells.
                    let luminance =
                        color.red * 0.299 +
                        color.green * 0.587 +
                        color.blue * 0.114;

                    return luminance >= 160;
                }
            } catch (e) {
                // Some intermediate actors may not expose a usable theme
                // node while Cinnamon is changing themes. Try the parent.
            }

            actor = actor.get_parent();
        }

        return false;
    },

    _usesLightPanelStyle: function() {
        if (this._panelColorMode === "light")
            return true;

        if (this._panelColorMode === "dark")
            return false;

        return this._isLightPanel();
    },

    _draw: function(area) {
        let cr = area.get_context();

        let width = area.width;

        // The DrawingArea occupies the full panel height. The actual
        // visualizer may use a smaller region in Manual mode.
        let fullHeight = area.height;
        let height = Math.max(
            1,
            Math.min(
                fullHeight,
                Math.round(Number(this._visualHeight) || fullHeight)
            )
        );

        let visualY = Math.max(
            0,
            Math.min(
                fullHeight - height,
                Math.round(Number(this._visualY) || 0)
            )
        );

        // Draw the visualization in its own vertical region.
        cr.save();
        cr.translate(0, visualY);
        cr.rectangle(0, 0, width, height);
        cr.clip();

        // Transparent background
        cr.setSourceRGBA(0, 0, 0, 0);
        cr.paint();

        // Re-evaluate during repaint so switching the Cinnamon theme takes
        // effect immediately without restarting or reloading the applet.
        let lightPanel = this._usesLightPanelStyle();

        let gap = this._separator;

        let barWidth = this._barWidth;
        let totalWidth =
            barWidth * this._barCount
            + gap * (this._barCount - 1);

        let offset = Math.max(
            0,
            (width - totalWidth) / 2
        );

        // VU Meter: a single horizontal level meter
        if (this._skin === "vu") {
            let vuSum = 0;
            let vuPeak = 0;

            for (let v = 0; v < this._barCount; v++) {
                vuSum += this._bars[v] / 100;

                vuPeak = Math.max(
                    vuPeak,
                    this._peaks[v] / 100
                );
            }

            // Average level instead of maximum level
            let vuLevel =
                Math.min(
                    1,
                    (vuSum / Math.max(1, this._barCount)) * 2.5
                );

            let vuHeight = Math.max(
                4,
                Math.min(8, height)
            );

            let vuY = Math.floor(
                (height - vuHeight) / 2
            );

            // Subtle background
            cr.setSourceRGBA(
                0.18, 0.18, 0.18, 0.35
            );

            cr.rectangle(
                0,
                vuY,
                width,
                vuHeight
            );
            cr.fill();

            // Classic VU scale: green -> yellow -> red
            if (vuLevel > 0) {
                let vuGradient =
                    new Cairo.LinearGradient(
                        0,
                        0,
                        width,
                        0
                    );

                vuGradient.addColorStopRGBA(
                    0.00, 0.10, 0.80, 0.15, 0.95
                );

                vuGradient.addColorStopRGBA(
                    0.70, 0.10, 0.80, 0.15, 0.95
                );

                vuGradient.addColorStopRGBA(
                    0.82, 1.00, 0.82, 0.10, 0.95
                );

                vuGradient.addColorStopRGBA(
                    1.00, 0.90, 0.20, 0.20, 0.95
                );

                cr.setSource(vuGradient);

                cr.rectangle(
                    0,
                    vuY,
                    Math.max(1, vuLevel * width),
                    vuHeight
                );
                cr.fill();
            }

            // Peak-markering
            if (vuPeak > 0) {
                let peakX =
                    Math.max(
                        0,
                        Math.min(width - 1, vuPeak * width)
                    );

                cr.setSourceRGBA(
                    1.0, 1.0, 1.0, 0.95
                );

                cr.rectangle(
                    Math.max(0, peakX - 1),
                    Math.max(0, vuY - 2),
                    2,
                    vuHeight + 4
                );
                cr.fill();
            }

            return;
        }

        for (let i = 0; i < this._barCount; i++) {

            let value = this._bars[i] / 100;

            let barHeight =
                Math.max(1, value * height);

            let x =
                offset + i * (barWidth + gap);

            let y =
                height - barHeight;

            // Vacuum Fluorescent: turquoise VFD segments with a soft glow,
            // dim inactive cells and an amber peak marker.
            if (this._skin === "vacuumfluorescent") {
                let segmentHeight = 2;
                let pitch = 4;
                let rows = Math.max(1, Math.floor(height / pitch));
                let litRows = Math.ceil(value * rows);

                for (let s = 0; s < rows; s++) {
                    let sy = height - (s + 1) * pitch + 1;

                    if (s < litRows) {
                        if (lightPanel) {
                            cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                            cr.rectangle(x - 0.4, sy - 0.4, barWidth + 0.8, segmentHeight + 0.8);
                            cr.fill();
                        }

                        cr.setSourceRGBA(0.14, 1.0, 0.84, 0.18);
                        cr.rectangle(x - 1, sy - 1, barWidth + 2, segmentHeight + 2);
                        cr.fill();

                        cr.setSourceRGBA(0.36, 1.0, 0.88, 1.0);
                    } else {
                        continue;
                    }

                    cr.rectangle(x, sy, barWidth, segmentHeight);
                    cr.fill();
                }

                if (this._peaks[i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[i] / 100) * rows));
                    let peakY = Math.max(0, height - peakRow * pitch + 1);
                    cr.setSourceRGBA(1.0, 0.55, 0.16, 1.0);
                    cr.rectangle(x, peakY, barWidth, 2);
                    cr.fill();
                }

                continue;
            }

            // Amber Analyzer: warm segmented display.
            if (this._skin === "amberanalyzer") {
                let pitch = 3;
                let rows = Math.max(1, Math.floor(height / pitch));
                let litRows = Math.ceil(value * rows);

                for (let s = 0; s < rows; s++) {
                    let sy = height - (s + 1) * pitch + 1;

                    if (s < litRows) {
                        let level = s / Math.max(1, rows - 1);

                        // A narrow dark outline separates each active amber
                        // cell in both panel modes.
                        cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                        cr.rectangle(
                            x - 0.4,
                            sy - 0.4,
                            barWidth + 0.8,
                            2.8
                        );
                        cr.fill();

                        cr.setSourceRGBA(1.0, 0.41 + 0.43 * level, 0.03 + 0.12 * level, 1.0);
                    } else {
                        // Inactive Amber Analyzer cells stay transparent in
                        // both panel modes. Active cells define the display.
                        continue;
                    }

                    cr.rectangle(x, sy, barWidth, 2);
                    cr.fill();
                }

                if (this._peaks[i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[i] / 100) * rows));
                    let peakY = Math.max(0, height - peakRow * pitch + 1);
                    cr.setSourceRGBA(1.0, 0.16, 0.07, 1.0);
                    cr.rectangle(x, peakY, barWidth, 1);
                    cr.fill();
                }

                continue;
            }

            // LED Tower: individual green, yellow and red LED cells.
            if (this._skin === "ledtower") {
                let dotWidth = Math.max(1, Math.min(barWidth, 3));
                let pitch = 3;
                let rows = Math.max(1, Math.floor(height / pitch));
                let litRows = Math.ceil(value * rows);

                for (let s = 0; s < rows; s++) {
                    let sy = height - (s + 1) * pitch + 1;
                    let level = (s + 1) / rows;

                    if (s >= litRows) {
                        continue;
                    } else {
                        cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                        cr.rectangle(x - 0.4, sy - 0.4, dotWidth + 0.8, 2.8);
                        cr.fill();

                        if (level > 0.75)
                        cr.setSourceRGBA(1.0, 0.18, 0.12, 1.0);
                        else if (level > 0.50)
                            cr.setSourceRGBA(1.0, 0.80, 0.10, 1.0);
                        else
                            cr.setSourceRGBA(0.16, 0.88, 0.29, 1.0);
                    }

                    cr.rectangle(x, sy, dotWidth, 2);
                    cr.fill();
                }

                if (this._peaks[i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[i] / 100) * rows));
                    let peakY = Math.max(0, height - peakRow * pitch + 1);
                    cr.setSourceRGBA(1.0, 0.96, 0.82, 1.0);
                    cr.rectangle(x, peakY, dotWidth, 2);
                    cr.fill();
                }

                continue;
            }

            // Futuristic Dashboard: outlined cyan columns.
            if (this._skin === "futuristicdashboard") {
                let dashboardHeight = Math.max(2, value * (height - 1));
                let dashboardY = height - dashboardHeight;

                if (lightPanel) {
                    cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                    cr.setLineWidth(3);
                    cr.moveTo(x + 0.5, height);
                    cr.lineTo(x + 0.5, dashboardY + 0.5);
                    cr.lineTo(x + barWidth, dashboardY + 0.5);
                    cr.stroke();
                }

                cr.setSourceRGBA(0.18 + value * 0.33, 0.82 - value * 0.18, 1.0, 0.92);
                cr.setLineWidth(1);
                cr.moveTo(x + 0.5, height);
                cr.lineTo(x + 0.5, dashboardY + 0.5);
                cr.lineTo(x + barWidth, dashboardY + 0.5);
                cr.stroke();

                cr.setSourceRGBA(0.66, 0.96, 1.0, 0.82);
                cr.rectangle(x + barWidth - 1, height - 1, 1, 1);
                cr.fill();

                if (this._peaks[i] > 0) {
                    let peakY = height - (this._peaks[i] / 100) * height;
                    cr.setSourceRGBA(1.0, 1.0, 1.0, 1.0);
                    cr.rectangle(x + 1, Math.max(0, peakY - 2), 1, 1);
                    cr.fill();
                }

                continue;
            }

            // Oscilloscope Blocks: monochrome phosphor blocks with a short
            // glow.
            if (this._skin === "oscilloscopeblocks") {
                let pitch = 4;
                let rows = Math.max(1, Math.floor(height / pitch));
                let litRows = Math.ceil(value * rows);

                for (let s = 0; s < litRows; s++) {
                    let sy = height - (s + 1) * pitch + 1;
                    let alpha = 0.58 + 0.40 * ((s + 1) / rows);

                    if (lightPanel) {
                        cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                        cr.rectangle(x - 0.4, sy - 0.4, barWidth + 0.8, 2.8);
                        cr.fill();
                    }

                    cr.setSourceRGBA(0.20, 1.0, 0.39, 0.16);
                    cr.rectangle(x - 1, sy - 1, barWidth + 2, 4);
                    cr.fill();

                    cr.setSourceRGBA(0.29, 1.0, 0.47, alpha);
                    cr.rectangle(x, sy, barWidth, 2);
                    cr.fill();
                }

                continue;
            }

            // Cassette Deck: warm Hi-Fi segments with red overload cells.
            if (this._skin === "cassettedeck") {
                let pitch = 3;
                let rows = Math.max(1, Math.floor(height / pitch));
                let litRows = Math.ceil(value * rows);

                for (let s = 0; s < rows; s++) {
                    let sy = height - (s + 1) * pitch + 1;
                    let level = (s + 1) / rows;

                    if (s >= litRows) {
                        continue;
                    } else {
                        cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                        cr.rectangle(x - 0.4, sy - 0.4, barWidth + 0.8, 2.8);
                        cr.fill();

                        if (level > 0.75)
                            cr.setSourceRGBA(1.0, 0.24, 0.14, 1.0);
                        else
                            cr.setSourceRGBA(1.0, 0.90, 0.59, 0.96);
                    }

                    cr.rectangle(x, sy, barWidth, 2);
                    cr.fill();
                }

                if (this._peaks[i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[i] / 100) * rows));
                    let peakY = Math.max(0, height - peakRow * pitch + 1);
                    cr.setSourceRGBA(1.0, 0.18, 0.12, 1.0);
                    cr.rectangle(x + 1, peakY, Math.max(1, barWidth - 2), 2);
                    cr.fill();
                }

                continue;
            }

            // Pixel Plasma: fixed cyan, blue, violet and magenta pixel bands.
            if (this._skin === "pixelplasma") {
                let dotWidth = Math.max(1, Math.min(barWidth, 3));
                let pitch = 3;
                let rows = Math.max(1, Math.floor(height / pitch));
                let litRows = Math.ceil(value * rows);

                for (let s = 0; s < rows; s++) {
                    let sy = height - (s + 1) * pitch + 1;
                    let level = (s + 1) / rows;

                    if (s >= litRows) {
                        continue;
                    } else {
                        cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                        cr.rectangle(x - 0.4, sy - 0.4, dotWidth + 0.8, 2.8);
                        cr.fill();

                        if (level > 0.75)
                            cr.setSourceRGBA(1.0, 0.22, 0.80, 1.0);
                        else if (level > 0.50)
                            cr.setSourceRGBA(0.61, 0.29, 1.0, 1.0);
                        else if (level > 0.25)
                            cr.setSourceRGBA(0.31, 0.59, 1.0, 1.0);
                        else
                            cr.setSourceRGBA(0.13, 0.82, 1.0, 1.0);
                    }

                    cr.rectangle(x, sy, dotWidth, 2);
                    cr.fill();
                }

                if (this._peaks[i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[i] / 100) * rows));
                    let peakY = Math.max(0, height - peakRow * pitch + 1);
                    cr.setSourceRGBA(1.0, 1.0, 1.0, 1.0);
                    cr.rectangle(x, peakY, dotWidth, 1);
                    cr.fill();
                }

                continue;
            }

            // Oscilloscope-skin
            if (this._skin === "oscilloscope") {
                  // Draw the entire oscilloscope only once per frame.
                  if (i > 0)
                      continue;

                  let centerY = height / 2;

                  // Svag amber mittlinje
                  cr.setSourceRGBA(
                      0.65, 0.25, 0.04, 0.20
                  );

                  cr.setLineWidth(1);
                  cr.moveTo(0, Math.floor(centerY) + 0.5);
                  cr.lineTo(width, Math.floor(centerY) + 0.5);
                  cr.stroke();

                  let points = Math.max(
                      2,
                      Math.min(
                          this._barCount,
                          Math.floor(width / 2)
                      )
                  );

                  let step =
                      width / Math.max(1, points - 1);

                  // Glow
                  cr.setSourceRGBA(
                      1.0, 0.30, 0.02, 0.18
                  );

                  cr.setLineWidth(4);
                  cr.moveTo(0, centerY);

                  for (let p = 0; p < points; p++) {
                      let index = Math.floor(
                          p *
                          (this._barCount - 1) /
                          Math.max(1, points - 1)
                      );

                      let level =
                          this._bars[index] / 100;

                      // Spegla signalen runt mittlinjen.
                      let amplitude =
                          level * height * 0.45;

                      let y;

                      if (p === 0) {
                          y = centerY;
                      } else {
                          let direction =
                              (p % 2 === 0) ? -1 : 1;

                          y =
                              centerY +
                              direction * amplitude;
                      }

                      cr.lineTo(
                          p * step,
                          y
                      );
                  }

                  cr.stroke();

                  if (lightPanel) {
                      // Dark contour behind the active oscilloscope trace.
                      cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                      cr.setLineWidth(3.5);
                      cr.moveTo(0, centerY);

                      for (let p = 0; p < points; p++) {
                          let index = Math.floor(
                              p * (this._barCount - 1) /
                              Math.max(1, points - 1)
                          );
                          let level = this._bars[index] / 100;
                          let amplitude = level * height * 0.45;
                          let traceY = p === 0
                              ? centerY
                              : centerY + ((p % 2 === 0) ? -1 : 1) * amplitude;

                          cr.lineTo(p * step, traceY);
                      }

                      cr.stroke();
                  }

                  // Huvudkurva
                  cr.setSourceRGBA(
                      1.0, 0.58, 0.08, 1.0
                  );

                  cr.setLineWidth(1.5);
                  cr.moveTo(0, centerY);

                  for (let p = 0; p < points; p++) {
                      let index = Math.floor(
                          p *
                          (this._barCount - 1) /
                          Math.max(1, points - 1)
                      );

                      let level =
                          this._bars[index] / 100;

                      let amplitude =
                          level * height * 0.45;

                      let y;

                      if (p === 0) {
                          y = centerY;
                      } else {
                          let direction =
                              (p % 2 === 0) ? -1 : 1;

                          y =
                              centerY +
                              direction * amplitude;
                      }

                      cr.lineTo(
                          p * step,
                          y
                      );
                  }

                  cr.stroke();

                  // Peakindikator
                  let oscPeak = 0;

                  for (let q = 0; q < this._barCount; q++) {
                      oscPeak = Math.max(
                          oscPeak,
                          this._peaks[q] / 100
                      );
                  }

                  if (oscPeak > 0.75) {
                      let peakY =
                          centerY -
                          oscPeak * height * 0.45;

                      cr.setSourceRGBA(
                          1.0, 0.85, 0.35, 0.95
                      );

                      cr.setLineWidth(2);
                      cr.moveTo(
                          Math.max(0, width - 8),
                          peakY - 2
                      );
                      cr.lineTo(
                          width,
                          peakY + 2
                      );
                      cr.stroke();
                  }

                  continue;
              }

                  if (this._skin === "digital80") {
                  let digitalWidth = Math.max(3, barWidth);
                  let digitalSegments = Math.max(
                      1,
                      Math.floor(height / 5)
                  );

                  let litSegments = Math.ceil(
                      value * digitalSegments
                  );

                  for (let s = 0; s < digitalSegments; s++) {
                      let sy =
                          height -
                          (s + 1) * 5 +
                          1;

                      if (s >= litSegments) {
                          continue;
                      } else if (s >= digitalSegments * 0.85) {
                          cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                          cr.rectangle(
                              x - 0.4,
                              sy - 0.4,
                              digitalWidth + 0.8,
                              4.8
                          );
                          cr.fill();

                          cr.setSourceRGBA(
                              1.0, 0.48, 0.05, 0.98
                          );
                      } else {
                          cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                          cr.rectangle(
                              x - 0.4,
                              sy - 0.4,
                              digitalWidth + 0.8,
                              4.8
                          );
                          cr.fill();

                          cr.setSourceRGBA(
                              0.30, 1.0, 0.45, 0.98
                          );
                      }

                      cr.rectangle(
                          x,
                          sy,
                          digitalWidth,
                          4
                      );
                      cr.fill();
                  }

                  if (this._peaks[i] > 0) {
                      let peakSegment = Math.floor(
                          (this._peaks[i] / 100) *
                          digitalSegments
                      );

                      let peakY =
                          height -
                          Math.max(1, peakSegment) * 5 +
                          1;

                      cr.setSourceRGBA(
                          1.0, 1.0, 0.70, 1.0
                      );

                      cr.rectangle(
                          x,
                          Math.max(0, peakY),
                          digitalWidth,
                          4
                      );
                      cr.fill();
                  }

                  continue;
              }

              if (this._skin === "dotmatrix") {
                let dotSize = Math.max(1, Math.min(barWidth, 3));
                let dotGap = Math.max(1, gap);
                let rows = Math.max(
                    1,
                    Math.floor(height / (dotSize + dotGap))
                );

                let litRows = Math.ceil(value * rows);

                for (let d = 0; d < litRows; d++) {
                    let dy =
                        height -
                        (d + 1) * (dotSize + dotGap) +
                        dotGap;

                    let level = (d + 1) / rows;

                    // Dot Matrix: green, red only in top 10 %
                    if (level > 0.90) {
                        cr.setSourceRGBA(0.90, 0.05, 0.05, 0.95);
                    } else {
                        cr.setSourceRGBA(0.10, 0.80, 0.15, 0.95);
                    }

                    cr.rectangle(
                        x,
                        dy,
                        dotSize,
                        dotSize
                    );
                    cr.fill();
                }

                // Peak marker
                if (this._peaks[i] > 0) {
                    let peakY =
                        height -
                        (this._peaks[i] / 100) * height;

                    cr.setSourceRGBA(1.0, 1.0, 1.0, 0.95);

                    cr.rectangle(
                        x,
                        Math.max(0, peakY - 1),
                        dotSize,
                        2
                    );

                    cr.fill();
                }

                continue;
            }

            // 80s Car Stereo-skin
            if (this._skin === "fire") {
            let fireWidth = Math.max(2, barWidth);
            let fireGap = Math.max(0, gap);

            let totalWidth =
                fireWidth * this._barCount +
                fireGap * (this._barCount - 1);

            let fireOffset =
                Math.max(0, (width - totalWidth) / 2);

            let fx =
                fireOffset +
                i * (fireWidth + fireGap);

            let fireValue = Math.min(1, value * 1.25);

            let fireHeight =
                Math.max(2, fireValue * height);

            let fy = height - fireHeight;

            // Fire: blue-hot base -> red/orange -> yellow-white tip
            let fireGradient =
                new Cairo.LinearGradient(
                    0,
                    height,
                    0,
                    fy
                );

            fireGradient.addColorStopRGBA(
                0.00, 0.10, 0.18, 0.45, 0.95
            );
            fireGradient.addColorStopRGBA(
                0.12, 0.10, 0.18, 0.45, 0.95
            );
            fireGradient.addColorStopRGBA(
                0.25, 0.55, 0.03, 0.01, 0.95
            );
            fireGradient.addColorStopRGBA(
                0.62, 1.00, 0.38, 0.03, 0.95
            );
            fireGradient.addColorStopRGBA(
                0.84, 1.00, 0.75, 0.05, 0.95
            );
            fireGradient.addColorStopRGBA(
                1.00, 1.00, 0.95, 0.55, 0.95
            );

            cr.setSource(fireGradient);

            let mid = fx + fireWidth / 2;
            let left = fx;
            let right = fx + fireWidth;

            // Flame-shaped top
            let tipOffset =
                ((i * 7) % 5) * 0.45;

            cr.moveTo(left, height);
            cr.lineTo(left, fy + fireHeight * 0.18);
            cr.lineTo(
                left + fireWidth * 0.25,
                fy + fireHeight * 0.32
            );
            cr.lineTo(
                mid - fireWidth * 0.08,
                fy + fireHeight * (0.12 + tipOffset / 20)
            );
            cr.lineTo(
                mid,
                fy
            );
            cr.lineTo(
                mid + fireWidth * 0.10,
                fy + fireHeight * 0.22
            );
            cr.lineTo(
                right - fireWidth * 0.22,
                fy + fireHeight * 0.08
            );
            cr.lineTo(right, fy + fireHeight * 0.28);
            cr.lineTo(right, height);
            cr.closePath();
            cr.fill();

            // Bright flame core at higher levels
            if (value > 0.70) {
                cr.setSourceRGBA(1.0, 0.92, 0.45, 0.95);

                cr.rectangle(
                    fx + fireWidth * 0.30,
                    fy + fireHeight * 0.25,
                    fireWidth * 0.40,
                    fireHeight * 0.55
                );
                cr.fill();
            }

            // Peak marker
            if (this._peaks[i] > 0) {
                let peakY =
                    height -
                    (this._peaks[i] / 100) * height;

                cr.setSourceRGBA(1.0, 1.0, 1.0, 0.95);

                cr.rectangle(
                    fx,
                    Math.max(0, peakY - 1),
                    fireWidth,
                    1
                );
                cr.fill();
            }

            continue;
        }

        if (this._skin === "spectrum") {
            let spectrumWidth = Math.max(2, barWidth);
            let spectrumGap = Math.max(0, gap);

            let totalWidth =
                spectrumWidth * this._barCount +
                spectrumGap * (this._barCount - 1);

            let spectrumOffset =
                Math.max(0, (width - totalWidth) / 2);

            let sx =
                spectrumOffset +
                i * (spectrumWidth + spectrumGap);

            let spectrumHeight =
                Math.max(2, value * height);

            let sy = height - spectrumHeight;

            // Classic Spectrum: pointed tops
            if (value > 0.80) {
                cr.setSourceRGBA(0.95, 0.10, 0.05, 0.95);
            } else if (value > 0.55) {
                cr.setSourceRGBA(1.0, 0.75, 0.05, 0.95);
            } else {
                cr.setSourceRGBA(0.10, 0.80, 0.15, 0.95);
            }

            // Classic Spectrum: solid needle shape
            let needleWidth = Math.max(1, spectrumWidth);

            cr.moveTo(
                sx + spectrumWidth / 2,
                height
            );

            cr.lineTo(
                sx + spectrumWidth / 2 - needleWidth / 2,
                sy + spectrumHeight * 0.45
            );

            cr.lineTo(
                sx + spectrumWidth / 2,
                sy
            );

            cr.lineTo(
                sx + spectrumWidth / 2 + needleWidth / 2,
                sy + spectrumHeight * 0.45
            );

            cr.closePath();
            cr.fill();
            cr.fill();

            // Peak marker
            if (this._peaks[i] > 0) {
                let peakY =
                    height -
                    (this._peaks[i] / 100) * height;

                cr.setSourceRGBA(1.0, 1.0, 1.0, 0.95);

                cr.rectangle(
                    sx,
                    Math.max(0, peakY - 1),
                    spectrumWidth,
                    1
                );
                cr.fill();
            }

            continue;
        }

        if (this._skin === "stereo80") {
                // Visual level curve for 80's Car Stereo.
                // Keeps low/normal levels relatively calm while allowing
                // strong peaks to use the full bar height.
                value = Math.min(1, value * 1.25);

                let segmentHeight = 2;
                let segmentGap = Math.max(1, gap);
                let segments = Math.max(
                    1,
                    Math.floor(height / (segmentHeight + segmentGap))
                );

                let litSegments = Math.ceil(value * segments);

                for (let s = 0; s < litSegments; s++) {
                    let sy =
                        height -
                        (s + 1) * (segmentHeight + segmentGap) +
                        segmentGap;

                    let level = (s + 1) / segments;

                    cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                    cr.rectangle(x - 0.4, sy - 0.4, barWidth + 0.8, segmentHeight + 0.8);
                    cr.fill();

                    // 80s Car Stereo: orange
                    cr.setSourceRGBA(1.0, 0.42, 0.05, 0.95);

                    cr.rectangle(
                        x,
                        sy,
                        barWidth,
                        segmentHeight
                    );
                    cr.fill();
                }

                // Peak marker
                if (this._peaks[i] > 0) {
                    let peakY =
                        height -
                        (this._peaks[i] / 100) * height;

                    cr.setSourceRGBA(1.0, 1.0, 1.0, 0.95);

                    cr.rectangle(
                        x,
                        Math.max(0, peakY - 1),
                        barWidth,
                        2
                    );

                    cr.fill();
                }

                continue;
            }

            // Neon Line
            if (this._skin === "neon") {
                // Draw the entire line only once.
                if (i > 0)
                    continue;

                let points = Math.max(
                    2,
                    Math.min(this._barCount, Math.floor(width / 3))
                );

                let step = width / Math.max(1, points - 1);

                // Return the Y position for each point.
                // Leave a small top margin so the glow is not clipped.
                function neonY(p) {
                    let index = Math.floor(
                        p * (this._barCount - 1) /
                        Math.max(1, points - 1)
                    );

                    let level = Math.max(
                        0,
                        Math.min(1, this._bars[index] / 100)
                    );

                    return (height - 2) - level * (height - 4);
                }

                // Outer glow
                cr.setSourceRGBA(0.00, 0.65, 1.00, 0.16);
                cr.setLineWidth(7);
                cr.setLineCap(Cairo.LineCap.ROUND);
                cr.setLineJoin(Cairo.LineJoin.ROUND);

                cr.moveTo(0, neonY.call(this, 0));

                for (let p = 1; p < points; p++) {
                    cr.lineTo(
                        p * step,
                        neonY.call(this, p)
                    );
                }

                cr.stroke();

                // Inre glow
                cr.setSourceRGBA(0.00, 0.85, 1.00, 0.38);
                cr.setLineWidth(4);

                cr.moveTo(0, neonY.call(this, 0));

                for (let p = 1; p < points; p++) {
                    cr.lineTo(
                        p * step,
                        neonY.call(this, p)
                    );
                }

                cr.stroke();

                if (lightPanel) {
                    // Preserve a dark edge around the cyan line on light
                    // panels without changing the line geometry.
                    cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
                    cr.setLineWidth(3.5);
                    cr.moveTo(0, neonY.call(this, 0));

                    for (let p = 1; p < points; p++) {
                        cr.lineTo(
                            p * step,
                            neonY.call(this, p)
                        );
                    }

                    cr.stroke();
                }

                // Bright neon core
                cr.setSourceRGBA(0.55, 0.95, 1.00, 1.00);
                cr.setLineWidth(1.5);

                cr.moveTo(0, neonY.call(this, 0));

                for (let p = 1; p < points; p++) {
                    cr.lineTo(
                        p * step,
                        neonY.call(this, p)
                    );
                }

                cr.stroke();

                continue;
            }

            // Classic Neon
            if (this._skin === "classicneon") {
                // Dedicated visual level boost for Classic Neon.
                value = Math.min(1, value * 1.25);

                // Narrow classic spectrum bars with cyan neon glow.
                // The bar width is intentionally kept narrow regardless of
                // the global bar_width setting.
                let neonWidth = 1;

                // Classic Neon har egen horisontell geometri.
                // 1 px core with 3 px between bar centers.
                let neonPitch = 3;
                let neonTotalWidth =
                    neonPitch * (this._barCount - 1) + neonWidth;

                let neonOffset =
                    Math.max(0, (width - neonTotalWidth) / 2);

                let neonX =
                    neonOffset + i * neonPitch;

                let neonHeight =
                    Math.max(1, value * height);

                let neonY =
                    height - neonHeight;

                // Outer glow
                cr.setSourceRGBA(
                    0.00, 0.55, 1.00, 0.16
                );

                cr.rectangle(
                    neonX - 1.5,
                    neonY,
                    neonWidth + 3,
                    neonHeight
                );
                cr.fill();

                // Inner blue glow
                cr.setSourceRGBA(
                    0.00, 0.78, 1.00, 0.38
                );

                cr.rectangle(
                    neonX - 0.75,
                    neonY,
                    neonWidth + 1.5,
                    neonHeight
                );
                cr.fill();

                // The neon bar itself
                let neonGradient =
                    new Cairo.LinearGradient(
                        0,
                        height,
                        0,
                        neonY
                    );

                neonGradient.addColorStopRGBA(
                    0.00,
                    0.00, 0.35, 0.85, 0.95
                );

                neonGradient.addColorStopRGBA(
                    0.55,
                    0.00, 0.72, 1.00, 1.00
                );

                neonGradient.addColorStopRGBA(
                    1.00,
                    0.45, 0.96, 1.00, 1.00
                );

                cr.setSource(neonGradient);

                cr.rectangle(
                    neonX,
                    neonY,
                    neonWidth,
                    neonHeight
                );
                cr.fill();

                // Bright cyan top on each bar
                cr.setSourceRGBA(
                    0.65, 1.00, 1.00, 0.95
                );

                cr.rectangle(
                    neonX,
                    neonY,
                    neonWidth,
                    Math.min(1.5, neonHeight)
                );
                cr.fill();

                continue;
            }

            // Cyan/blue color
            // Retro LED colors: green -> yellow -> red
            let bottom = height;
            let top = y;

            // One shared outline behind the complete multicolour bar.
            cr.setSourceRGBA(0.02, 0.02, 0.02, 0.92);
            cr.rectangle(
                x - 0.4,
                top - 0.4,
                barWidth + 0.8,
                bottom - top + 0.8
            );
            cr.fill();

            // Green: bottom 55%
            let greenTop = Math.max(
                top,
                height - height * 0.55
            );

            if (bottom > greenTop) {
                cr.setSourceRGBA(0.10, 0.80, 0.15, 0.95);
                cr.rectangle(
                    x,
                    greenTop,
                    barWidth,
                    bottom - greenTop
                );
                cr.fill();
            }

            // Yellow: 55–80%
            let yellowTop = Math.max(
                top,
                height - height * 0.80
            );

            if (greenTop > yellowTop) {
                cr.setSourceRGBA(1.0, 0.85, 0.05, 0.95);
                cr.rectangle(
                    x,
                    yellowTop,
                    barWidth,
                    greenTop - yellowTop
                );
                cr.fill();
            }

            // Red: top 20%
            if (yellowTop > top) {
                cr.setSourceRGBA(0.90, 0.05, 0.05, 0.95);
                cr.rectangle(
                    x,
                    top,
                    barWidth,
                    yellowTop - top
                );
                cr.fill();
            }

            // Peak marker
            if (this._peaks[i] > 0) {
                let peakY =
                    height - (this._peaks[i] / 100) * height;

                cr.setSourceRGBA(
                    1.0,
                    1.0,
                    1.0,
                    0.95
                );

                cr.rectangle(
                    x,
                    Math.max(0, peakY - 1),
                    barWidth,
                    2
                );

                cr.fill();
            }

        }

        cr.restore();
        cr.$dispose();
    },

    on_panel_height_changed: function(panelHeight) {
        this._availablePanelHeight = panelHeight;
        this._updateHeight();
    },

    on_applet_added_to_panel: function() {
        this.enterEventId = this.actor.connect("enter-event", (actor, event) => this.on_enter_event(actor, event));
        this.leaveEventId = this.actor.connect("leave-event", (actor, event) => this.on_leave_event(actor, event));
        this._init_context_menu();
    },

    on_applet_removed_from_panel: function() {
        this._removed = true;
        this._cavaRestartPending = false;
        for (const { monitor, signal } of this._cavaMonitors) {
            monitor.disconnect(signal);
            monitor.cancel();
        }
        this._cavaMonitors = [];
        if (this._versionCheckId) {
            Mainloop.source_remove(this._versionCheckId);
            this._versionCheckId = null;
        }
        if (this._versionProbe)
            this._versionProbe.force_exit();
        if (this._compatibilityDialog)
            this._compatibilityDialog.close();

        if (this._animationId) {
            Mainloop.source_remove(
                this._animationId
            );

            this._animationId = null;
        }

        if (this._process) {
            try {
                this._process.force_exit();
            } catch (e) {
            }

            this._process = null;
        }

        this._stream = null;

        if (this.enterEventId)
            this.actor.disconnect(this.enterEventId);
        if (this.leaveEventId)
            this.actor.disconnect(this.leaveEventId);
    },

    /**
     * highlight:
     * @highlight (boolean): whether to turn on or off
     *
     * Turns on/off the highlight of the applet
     */
    highlight: function(highlight) {
        this.actor.change_style_pseudo_class("highlight", highlight);
    },

    on_enter_event: function(actor, event) {
        this.highlight(false);
    },

    on_leave_event: function(actor, event) {
        this.highlight(false);
    }
};


function main(metadata, orientation, panelHeight, instanceId) {
    return new AudioSpectrum(
        metadata,
        orientation,
        panelHeight,
        instanceId
    );
}
