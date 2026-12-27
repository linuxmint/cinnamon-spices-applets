const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const Clutter = imports.gi.Clutter;
const Cinnamon = imports.gi.Cinnamon;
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

const LEGACY_SENSITIVITY = 23;
const DEFAULT_SENSITIVITY = 650;
const ANIMATION_INTERVAL_MS = 20;
const HIGHLIGHT_DURATION_MS = 2000;
const WHEEL_COMMIT_MS = 220;
const WHEEL_READOUT_MS = 1200;
// Keep Cinnamon's font and scaling. Only style this instance's details label.
const DETAILS_STYLE = 'background: rgba(36, 38, 42, 0.96); background-gradient-direction: none; ' +
    'color: #eeeeef; border: 1px solid rgba(255, 255, 255, 0.14); ' +
    'border-radius: 6px; padding: 4px 8px; text-shadow: none;';
// A stalled stream must not leave the last loud frame on screen indefinitely.
const STALE_FRAME_US = 500000;
const LEGACY_BANDS_PER_CHANNEL = 128;
const WIDE_MIN_BANDS = 15;
const WIDE_STEREO_MIN_BANDS = 30;
// Relative to the saved bar count. The panel geometry always uses the saved count.
const SKIN_BAND_FACTORS = Object.freeze({electriccoral: 0.25});

// Relative gains from low to high for the 0.7.x Pulse backend at 23%.
// Its frequency bands shift with the bar count. Interpolate between
// two profiles estimated with test tones and broadband noise at 44.1 kHz.
const LEGACY_EQ_60 = [2.85, 2.45, 1.75, 1.70, 1.45, 1.25, 1.10, 0.90, 0.95, 0.90, 0.80, 0.75];
const LEGACY_EQ_120 = [3.80, 2.40, 1.85, 1.20, 0.95, 0.85, 0.80, 0.85, 0.95, 0.90, 0.80, 0.75];

function cavaVersion(output) {
    return output.trim().match(/^(?:cava\s+)?(?:\d+:)?v?((\d+)\.(\d+)(?:\.\d+)?)(?=$|[-+~\s])/i);
}

function isSystemCava(path) {
    return path === '/usr/bin/cava' || path === '/bin/cava';
}

// Relative gains for low, mid, upper mid and high frequencies.
// Apply the display EQ in CAVA before it clips the raw values to 100.
// Partial correction for reduced-band skins. K9N single-tone results at 30
// bands suggest roughly 4.2x / 2.6x in the treble. Start near the square
// root of those ratios and fade back to the baseline at 60 bands.
const WIDE_LEGACY = [1, 1, 1.10, 1.15, 1.25, 1.40, 1.55, 1.65, 1.80, 1.95, 2, 2];
const WIDE_MODERN = [1.10, 1.20, 1.35, 1.45, 1.60];
function spectrumEqualizer(section, legacy, bands, balance, reduced = false) {
    const strength = reduced ? Math.min(1, Math.max(0, (60 - bands) / 30)) : 0;
    const curve = legacy ? WIDE_LEGACY : WIDE_MODERN;
    const gains = balance === 'balanced' ? [1, 1.10, 1.25, 1.40] :
        balance === 'treble' ? [1, 1.15, 1.40, 1.70] : null;
    if (!legacy && !gains && !strength)
        return section;

    const mix = Math.max(0, Math.min(1, (bands - 60) / 60));
    // Keep the two-decimal legacy curve as the reference for every preset.
    const base = legacy ? LEGACY_EQ_60.map((gain, i) =>
        (gain + mix * (LEGACY_EQ_120[i] - gain)).toFixed(2)) :
        section.trim().split('\n').slice(1).map(line => line.split('=')[1].trim());

    // Approximate 44.1 kHz group boundaries. In 0.7.x the first midrange
    // group moves from slot 6 at 60 bands to slot 4 at 120 bands.
    const midStart = legacy ? Math.round(5 - 2 * mix) : 2;
    const upperStart = legacy ? 7 : 3;
    const highStart = legacy ? 10 : 4;
    const lines = base.map((value, i) => {
        const group = i < midStart ? 0 : i < upperStart ? 1 : i < highStart ? 2 : 3;
        const compensation = 1 + strength * (curve[i] - 1);
        const factor = compensation * (gains && group ? gains[group] : 1);
        const scaled = factor === 1 ? value : (Number(value) * factor).toFixed(4);
        return (i + 1) + ' = ' + scaled;
    });
    return '[eq]\n' + lines.join('\n') + '\n';
}

function AudioSpectrum(metadata, orientation, panelHeight, instanceId) {
    this._init(metadata, orientation, panelHeight, instanceId);
}

AudioSpectrum.prototype = {
    __proto__: Applet.Applet.prototype,

    // Fade only Cinnamon's temporary drag clone so the drop target stays visible.
    getDragActor: function() {
        const clone = Applet.Applet.prototype.getDragActor.call(this);
        if (clone && clone !== this.actor)
            clone.opacity = 102; // 40% of 255
        return clone;
    },

    _init: function(metadata, orientation, panelHeight, instanceId) {
        Applet.Applet.prototype._init.call(
            this,
            orientation,
            panelHeight,
            instanceId
        );

        this._metadata = metadata;
        this._styledLabel = null;
        this._cavaReady = false;
        this._installItem = null;
        this._installDialog = null;
        this._versionProbe = null;
        this._cavaPath = null;
        this._binaryReplaced = false;
        this._updateItem = null;
        this._updateDialog = null;
        this._updateProbe = null;
        this._cavaVersion = null;
        this._cavaMonitors = [];
        this._versionCheckId = null;
        this._compatibilityDialog = null;
        this._legacyCava = false;
        this._cavaRestartInProgress = false;
        this._cavaRestartPending = false;
        this._removed = false;
        this._recoveryId = null;
        this._recoveryAttempts = 0;
        this._retryItem = null;
        this._streamFailed = false;
        this._highlightRequested = false;
        this._highlightTimerId = null;

        // Cinnamon supplies the current panel height when the applet is
        // created. Keep it separately from the requested visualization
        // height so Auto mode can fit different panel sizes.
        this._availablePanelHeight = panelHeight;

        // The visualization manages its own horizontal geometry.
        this.actor.set_style("padding-left: 0px; padding-right: 0px;");

        // Cinnamon 6.6 checks spinbutton bounds with strict inequalities on
        // schema upgrades. Keep valid endpoints for this applet only.
        class SpectrumSettings extends Settings.AppletSettings {
            _checkSanity(value, spec) {
                if (spec.type === 'spinbutton' && typeof value === 'number' &&
                    (value === spec.min || value === spec.max))
                    return true;
                return super._checkSanity(value, spec);
            }
        }
        this._settings = new SpectrumSettings(this, this._metadata.uuid, instanceId);

        // Cinnamon binds saved values or schema defaults synchronously.

        this._settings.bind("bar_count", "_barCount", this._onBarCountChanged.bind(this));
        this._settings.bind("channel_mode", "_channelMode", this._onChannelModeChanged.bind(this));
        this._settings.bind("stereo_separator", "_stereoSeparator", this._onPanelColorModeChanged.bind(this));
        this._settings.bind("sensitivity", "_sensitivity", this._onSensitivityChanged.bind(this));
        this._settings.bind("frequency_balance", "_frequencyBalance", this._onFrequencyBalanceChanged.bind(this));
        this._wheelSignal = null;
        this._wheelValue = null;
        this._wheelCommitId = null;
        this._wheelReadoutId = null;
        this._settings.bind("wheel_sensitivity", "_wheelEnabled", this._syncWheel.bind(this));

        this._settings.bind("fps", "_fps", this._onFpsChanged.bind(this));

        this._settings.bind("gravity", "_gravity", this._onGravityChanged.bind(this));
        this._settings.bind("skin", "_skin", this._onSkinChanged.bind(this));
        this._settings.bind("show_tooltip", "_showTooltip", this._updateSpectrumTooltip.bind(this));
        this._settings.bind(
            "panel_color_mode",
            "_panelColorMode",
            this._onPanelColorModeChanged.bind(this)
        );

        // Current and target bar heights
        this._clearLevels();

        // Width is calculated automatically from the visualization geometry.
        this._width = 1;
        this._settings.bind("bar_width", "_barWidth", this._onBarWidthChanged.bind(this));
        this._settings.bind("separator", "_separator", this._onSeparatorChanged.bind(this));
        this._settings.bind(
            "height_mode",
            "_heightMode",
            this._onHeightChanged.bind(this)
        );

        this._settings.bind(
            "height",
            "_height",
            this._onHeightChanged.bind(this)
        );

        this._settings.bind(
            "vertical_alignment",
            "_verticalAlignment",
            this._onHeightChanged.bind(this)
        );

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

        // An idle panel still needs a fresh palette after a theme change.
        this._drawingArea.connect('style-changed', area => {
            if (!this._removed && !this._animationId)
                area.queue_repaint();
        });
        this.actor.add_actor(this._drawingArea);
        this._syncWheel();

        this._process = null;
        this._stream = null;
        this._animationId = null;
        this._lastSignalUs = null;

        this._reloadPending = false;
        this._addMenuAction(this._("Restart Audio Spectrum"), 'view-refresh-symbolic',
            () => this._restartApplet());
        this._menuSignal = this._applet_context_menu.connect('open-state-changed',
            (menu, open) => this._onContextMenu(open));
        this._detectCava();
    },

    // Reload only this edition. The asynchronous call lets the menu close first.
    _restartApplet: function() {
        if (this._removed || this._reloadPending)
            return;
        this._reloadPending = true;
        const failed = error => {
            this._reloadPending = false;
            if (!this._removed) {
                global.logError('Audio Spectrum: reload failed: ' + error);
                Main.notify(this._metadata.name, this._("Could not restart Audio Spectrum."));
            }
        };
        try {
            this._finishWheel(true);
            this._updateSpectrumTooltip();
            Gio.DBus.session.call('org.Cinnamon', '/org/Cinnamon', 'org.Cinnamon',
                'ReloadXlet', new GLib.Variant('(ss)', [this._metadata.uuid, 'APPLET']),
                null, Gio.DBusCallFlags.NONE, 12000, null, (bus, result) => {
                    try {
                        bus.call_finish(result);
                        this._reloadPending = false;
                    } catch (error) {
                        failed(error);
                    }
                });
        } catch (error) {
            failed(error);
        }
    },

    _addMenuAction: function(label, iconName, callback) {
        const item = new PopupMenu.PopupIconMenuItem(label, iconName, St.IconType.SYMBOLIC);
        item.connect('activate', callback);
        this._applet_context_menu.addMenuItem(item);
        return item;
    },

    _offerCavaInstall: function() {
        this._cancelRecovery(true);
        if (this._installItem)
            return;

        this._finishWheel(true);
        this._clearUpdateCheck();
        this._cavaPath = null;
        this._cavaReady = false;
        this._cavaVersion = null;
        if (this._compatibilityDialog)
            this._compatibilityDialog.close();
        if (this._animationId) {
            Mainloop.source_remove(this._animationId);
            this._animationId = null;
        }
        this._lastSignalUs = null;
        this._stream = null;
        if (this._process) {
            this._process.force_exit();
            this._process = null;
        }
        for (const values of [this._bars, this._targets, this._peaks, this._peakHoldUntil])
            values.fill(0);
        this._drawingArea.queue_repaint();

        this._installItem = this._addMenuAction(
            this._("Install CAVA"), 'system-software-install-symbolic', () => this._installCava());
        const hint = this._("CAVA is missing. Right-click Audio Spectrum and choose Install CAVA.");
        this._styleDetails(false);
        this.set_applet_tooltip(hint);
        // Later dismisses only the automatic offer. Keep the menu and detection active.
        if (this._settings.getValue('dismissed_cava_install'))
            return;

        // Let Cinnamon finish adding the applet before taking keyboard focus.
        const item = this._installItem;
        Mainloop.idle_add(() => {
            if (!this._removed && this._installItem === item)
                this._showInstallDialog();
            return GLib.SOURCE_REMOVE;
        });
    },

    _showInstallDialog: function(failed = false) {
        if (this._removed || !this._installItem || this._installDialog)
            return;

        const dialog = new ModalDialog.ModalDialog();
        const description = failed
            ? this._("Could not open the installer. Install the cava package using your system's package manager.")
            : this._("Audio Spectrum needs CAVA to display the spectrum. Would you like to install it now?") +
              '\n\n' + this._("You can also right-click the applet later and choose Install CAVA.");
        dialog.contentLayout.add_child(new Dialog.MessageDialogContent({
            title: this._metadata.name,
            description
        }));
        const buttons = [{
            label: failed ? this._("OK") : this._("Later"),
            key: Clutter.KEY_Escape,
            action: () => {
                if (this._installDialog !== dialog)
                    return;
                this._closeInstallDialog();
                if (!failed && !this._removed)
                    this._settings.setValue('dismissed_cava_install', true);
            }
        }];
        if (!failed) {
            buttons.push({
                label: this._("Install CAVA"),
                action: () => {
                    if (this._installDialog !== dialog)
                        return;
                    this._closeInstallDialog();
                    if (!this._removed && this._installItem)
                        this._installCava();
                }
            });
        }
        dialog.setButtons(buttons);
        dialog.connect('destroy', () => {
            if (this._installDialog === dialog)
                this._installDialog = null;
        });
        if (dialog.open()) {
            this._installDialog = dialog;
        } else {
            dialog.destroy();
            this.set_applet_tooltip(description);
            Main.notify(this._metadata.name, description);
        }
    },

    _closeInstallDialog: function() {
        const dialog = this._installDialog;
        this._installDialog = null;
        if (dialog)
            dialog.close();
    },

    _installCava: function() {
        // The system handles confirmation and authentication. Launching the
        // installer does not mean CAVA is installed. Keep watching for it.
        if (this._resolveCava()) {
            this._scheduleVersionCheck();
            return;
        }
        Gio.AppInfo.launch_default_for_uri_async('apt:cava', null, null, (source, result) => {
            try {
                Gio.AppInfo.launch_default_for_uri_finish(result);
                this._scheduleVersionCheck();
            } catch (e) {
                this._showInstallDialog(true);
            }
        });
    },

    _clearCavaWatches: function() {
        for (const { monitor, signal } of this._cavaMonitors) {
            monitor.disconnect(signal);
            monitor.cancel();
        }
        this._cavaMonitors = [];
    },

    _watchCava: function(path) {
        if (this._watchedPath === path && this._cavaMonitors.length)
            return;
        this._clearCavaWatches();
        this._watchedPath = path;

        // Only watch the selected binary after installation. While it is
        // missing, also catch installations outside the distribution path.
        const files = path ? [path] : new Set((GLib.getenv('PATH') || '').split(':')
            .filter(dir => GLib.path_is_absolute(dir))
            .map(dir => GLib.build_filenamev([dir, 'cava'])));
        for (const name of files) {
            try {
                const file = Gio.File.new_for_path(name);
                const monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
                const signal = monitor.connect('changed', (source, file, other, event) => {
                    if (path && (event === Gio.FileMonitorEvent.DELETED ||
                                 event === Gio.FileMonitorEvent.CREATED))
                        this._binaryReplaced = true;
                    this._scheduleVersionCheck();
                });
                this._cavaMonitors.push({ monitor, signal });
            } catch (e) {
                global.logError('Audio Spectrum: could not monitor ' + name + ': ' + e);
            }
        }
    },

    _systemCava: function() {
        const path = GLib.find_program_in_path('cava');
        if (!path || !GLib.get_home_dir)
            return path;
        // An explicitly exported private directory must not shadow system CAVA.
        const privatePath = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'lib', 'audio-spectrum', 'cava']);
        if (path !== privatePath)
            return path;
        for (const dir of (GLib.getenv('PATH') || '').split(':')) {
            if (!GLib.path_is_absolute(dir))
                continue;
            const candidate = GLib.build_filenamev([dir, 'cava']);
            if (candidate !== privatePath && GLib.file_test(candidate, GLib.FileTest.IS_REGULAR) &&
                GLib.file_test(candidate, GLib.FileTest.IS_EXECUTABLE))
                return candidate;
        }
        return null;
    },

    _resolveCava: function() {
        return this._systemCava();
    },

    _onContextMenu: function(open) {
        // A newly installed higher-priority executable won't trigger the
        // active file's monitor. Check on user interaction, without polling.
        if (open && this._cavaReady && !this._removed &&
            this._resolveCava() !== this._cavaPath)
            this._scheduleVersionCheck(0);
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
        const path = this._resolveCava();
        this._watchCava(path);
        if (!path) {
            if (retries > 0)
                this._scheduleVersionCheck(retries - 1);
            else
                this._offerCavaInstall();
            return;
        }

        const apply = output => {
            if (this._versionCheckId)
                return;
            if (this._resolveCava() !== path) {
                this._scheduleVersionCheck();
                return;
            }
            if (!cavaVersion(output) && retries > 0) {
                this._scheduleVersionCheck(retries - 1);
                return;
            }
            this._configureCava(output, path);
        };
        this._readCommand([path, '-v'], '_versionProbe', output => {
            // Some 0.7 builds include an OSC terminal title instead of a version.
            const version = output.replace(/\x1b\]0;[^\x07]*\x07/g, '').trim();
            // The installed Debian package cannot identify a private build.
            if (!cavaVersion(version) && isSystemCava(path))
                this._readCommand(['dpkg-query', '-W', '-f=${Version}', 'cava'], '_versionProbe', apply);
            else
                apply(version);
        });
    },

    _cancelProbe: function(slot) {
        const timer = slot + 'Timer';
        if (this[timer]) {
            Mainloop.source_remove(this[timer]);
            this[timer] = null;
        }
        const probe = this[slot];
        this[slot] = null;
        if (probe)
            probe.force_exit();
    },

    _readCommand: function(argv, slot, callback) {
        this._cancelProbe(slot);
        let process;
        try {
            const launcher = Gio.SubprocessLauncher.new(
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            launcher.setenv('LC_ALL', 'C', true);
            launcher.setenv('LANGUAGE', 'C', true);
            process = launcher.spawnv(argv);
        } catch (e) {
            callback('', -1);
            return;
        }
        this[slot] = process;
        const timer = slot + 'Timer';
        this[timer] = Mainloop.timeout_add(5000, () => {
            if (this[slot] === process) {
                this[timer] = null;
                this._cancelProbe(slot);
                if (!this._removed)
                    callback('', -1);
            }
            return GLib.SOURCE_REMOVE;
        });
        process.communicate_utf8_async(null, null, (source, result) => {
            let text = '';
            let status = -1;
            try {
                const [stdout, stderr] = source.communicate_utf8_finish(result).slice(-2);
                if (source.get_if_exited())
                    status = source.get_exit_status();
                if (status === 0)
                    text = (stdout || '').trim() || (stderr || '').trim();
            } catch (e) {
                if (!this._removed)
                    global.logError('Audio Spectrum: ' + argv[0] + ': ' + e);
            }
            if (this[slot] !== process)
                return;
            Mainloop.source_remove(this[timer]);
            this[timer] = null;
            this[slot] = null;
            if (!this._removed)
                callback(text, status);
        });
    },

    _configureCava: function(output, path) {
        const match = cavaVersion(output);
        const samePath = this._cavaReady && path === this._cavaPath;
        if (samePath && !this._binaryReplaced && (!match || match[1] === this._cavaVersion)) {
            if (this._streamFailed) {
                this._cancelRecovery(false);
                this._streamFailed = false;
                this._restartCava();
            }
            return;
        }

        this._cancelRecovery(true);
        // Save a pending change to the outgoing profile before switching engines.
        this._finishWheel(true);
        this._clearUpdateCheck();
        this._binaryReplaced = false;
        this._cavaPath = path;
        this._cavaVersion = match ? match[1] : null;
        this._cavaReady = false;
        const previous = this._settings.getValue('cava_profile');
        // CAVA 0.8 introduced the new analysis engine. Only the earlier
        // engine needs the lower sensitivity and the 256-value stereo limit.
        this._legacyCava = match
            ? Number(match[2]) === 0 && Number(match[3]) < 8
            : previous === 'legacy';

        if (match) {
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

        if (this._installItem) {
            this._closeInstallDialog();
            this._installItem.destroy();
            this._installItem = null;
        }
        this._cavaReady = true;
        this._updateSpectrumTooltip();
        // Draw the resting skin once. The first non-zero frame starts the timer.
        this._drawingArea.queue_repaint();
        this._restartCava();
        if (match && Number(match[2]) === 0) {
            this._updateItem = this._addMenuAction(
                this._("Check for CAVA updates"), 'view-refresh-symbolic', () => this._checkCavaUpdates());
        }
        if (this._compatibilityDialog && !this._legacyCava)
            this._compatibilityDialog.close();
        if (match && this._legacyCava && !this._compatibilityDialog &&
            !this._settings.getValue('hide_cava_notice'))
            this._showCavaNotice(match[1]);
    },

    _clearUpdateCheck: function() {
        this._cancelProbe('_updateProbe');
        if (this._updateDialog) {
            this._updateDialog.close();
            this._updateDialog = null;
        }
        if (this._updateItem) {
            this._updateItem.destroy();
            this._updateItem = null;
        }
    },

    _checkCavaUpdates: function() {
        if (this._removed || !this._updateItem || this._updateProbe || this._updateDialog)
            return;
        const unknown = this._("Could not verify an update for the active CAVA. Check your system's package manager.");
        if (!isSystemCava(this._cavaPath)) {
            this._showUpdateResult(this._("The active CAVA is outside the system package path. Updating the system package may not change it."));
            return;
        }
        if (this._resolveCava() !== this._cavaPath) {
            this._scheduleVersionCheck(0);
            this._showUpdateResult(unknown);
            return;
        }

        // Read local APT metadata only on request. Never refresh the cache,
        // authorize a transaction or install software in the background.
        const slot = '_updateProbe';
        this._readCommand(['apt-cache', 'policy', 'cava'], slot, policy => {
            const installed = policy.match(/^\s*Installed:\s*([^\s]+)\s*$/m);
            const candidate = policy.match(/^\s*Candidate:\s*([^\s]+)\s*$/m);
            const active = installed && cavaVersion(installed[1]);
            if (!active || active[1] !== this._cavaVersion || !candidate ||
                !cavaVersion(candidate[1])) {
                this._showUpdateResult(unknown);
                return;
            }
            const current = installed[1];
            const next = candidate[1];
            const upToDate = this._("No newer version of CAVA is available in the local package list.");
            if (current === next) {
                this._showUpdateResult(upToDate);
                return;
            }
            // Let dpkg handle epochs, revisions and prereleases.
            this._readCommand(['dpkg', '--compare-versions', next, 'gt', current], slot, (out, status) => {
                if (status !== 0) {
                    this._showUpdateResult(status === 1 ? upToDate : unknown);
                    return;
                }
                this._readCommand(['dpkg-query', '-W', '-f=${db:Status-Want}', 'cava'], slot, want => {
                    if (want === 'hold')
                        this._showUpdateResult(this._("The CAVA package is on hold."));
                    else if (want === 'install')
                        this._showUpdateResult(this._("Available from your package manager: CAVA %s").replace('%s', next), true);
                    else
                        this._showUpdateResult(unknown);
                });
            });
        });
    },

    _showUpdateResult: function(message, offer = false) {
        if (this._removed || !this._updateItem)
            return;
        const dialog = new ModalDialog.ModalDialog();
        const description = this._("Active CAVA: %s").replace('%s', this._cavaVersion) + '\n\n' + message;
        dialog.contentLayout.add_child(new Dialog.MessageDialogContent({
            title: this._("Audio Spectrum — CAVA updates"), description
        }));
        const buttons = [{
            label: this._("Close"), key: Clutter.KEY_Escape, action: () => dialog.close()
        }];
        let manager = null;
        if (offer) {
            try {
                manager = Gio.DesktopAppInfo.new('mintupdate.desktop');
            } catch (e) {
                // Other desktops can still show the available version.
            }
        }
        if (manager) {
            buttons.push({
                label: this._("Open Update Manager"),
                action: () => {
                    dialog.close();
                    try {
                        manager.launch([], null);
                    } catch (e) {
                        Main.notify(this._metadata.name, this._("Open your system's package manager to review updates."));
                    }
                }
            });
        }
        dialog.setButtons(buttons);
        dialog.connect('destroy', () => {
            if (this._updateDialog === dialog)
                this._updateDialog = null;
        });
        if (dialog.open())
            this._updateDialog = dialog;
        else {
            dialog.destroy();
            Main.notify(this._metadata.name, description);
        }
    },

    _showCavaNotice: function(version) {
        const dialog = new ModalDialog.ModalDialog();
        dialog.contentLayout.add_child(new Dialog.MessageDialogContent({
            title: this._("Audio Spectrum — CAVA compatibility"),
            description: this._("CAVA %s detected. Compatibility mode is active. Audio Spectrum has adjusted the frequency balance for this version.").replace('%s', version)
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

    _syncWheel: function() {
        if (!this._drawingArea || this._removed)
            return;
        if (this._wheelEnabled && !this._wheelSignal) {
            this._wheelSignal = this.actor.connect('scroll-event', this._onWheel.bind(this));
        } else if (!this._wheelEnabled && this._wheelSignal) {
            this.actor.disconnect(this._wheelSignal);
            this._wheelSignal = null;
            const changed = this._finishWheel(true);
            this._updateSpectrumTooltip();
            if (changed)
                this._restartCava();
        }
    },

    _onWheel: function(actor, event) {
        if (actor !== this.actor || !this._wheelEnabled || !this._cavaReady || this._removed ||
            global.settings.get_boolean('panel-edit-mode') || global.menuStack.length)
            return Clutter.EVENT_PROPAGATE;

        const mask = Clutter.ModifierType;
        const state = Cinnamon.get_event_state(event);
        if (!(state & mask.CONTROL_MASK) ||
            (state & (mask.SHIFT_MASK | mask.MOD1_MASK | mask.MOD4_MASK | mask.SUPER_MASK)))
            return Clutter.EVENT_PROPAGATE;

        // Use discrete vertical wheel events only, like Cinnamon's sound applet.
        const direction = event.get_scroll_direction();
        const up = direction === Clutter.ScrollDirection.UP;
        if (!up && direction !== Clutter.ScrollDirection.DOWN)
            return Clutter.EVENT_PROPAGATE;

        // The applet actor spans the panel. Exclude unused space in Manual mode.
        const [sx, sy] = event.get_coords();
        const area = this._drawingArea;
        const [ok, x, y] = area.transform_stage_point(sx, sy);
        const [top, height] = this._visualBounds(area.height);
        if (!ok || !(x >= 0 && x < area.width && y >= top && y < top + height))
            return Clutter.EVENT_PROPAGATE;

        const current = this._wheelValue ?? Number(this._sensitivity);
        const step = this._legacyCava ? 1 : 25;
        this._wheelValue = Math.max(5, Math.min(1000, current + (up ? step : -step)));

        // Show each detent immediately, but save and restart at most once per burst.
        if (this._wheelCommitId)
            Mainloop.source_remove(this._wheelCommitId);
        this._wheelCommitId = Mainloop.timeout_add(WHEEL_COMMIT_MS, () => {
            this._wheelCommitId = null;
            if (this._commitWheel())
                this._restartCava();
            return GLib.SOURCE_REMOVE;
        });
        if (this._wheelReadoutId)
            Mainloop.source_remove(this._wheelReadoutId);
        this._wheelReadoutId = Mainloop.timeout_add(WHEEL_READOUT_MS, () => {
            this._wheelReadoutId = null;
            this._updateSpectrumTooltip();
            // Reposition a still-visible label after restoring the full text.
            const tip = this._applet_tooltip;
            if (this._showTooltip && tip && tip.visible && !tip.preventShow)
                tip.show();
            return GLib.SOURCE_REMOVE;
        });
        this._updateSpectrumTooltip();
        const tip = this._applet_tooltip;
        if (tip && !tip.preventShow && typeof tip.show === 'function') {
            tip.mousePosition = [Math.round(sx), Math.round(sy)];
            tip.show();
        }
        return Clutter.EVENT_STOP;
    },

    _commitWheel: function() {
        const value = this._wheelValue;
        this._wheelValue = null;
        if (value == null || this._removed || value === Number(this._sensitivity))
            return false;
        // AppletSettings writes update bound properties without invoking the
        // external-change callback. The caller handles the audio restart.
        this._settings.setValue('sensitivity', value);
        return true;
    },

    _finishWheel: function(save) {
        if (this._wheelCommitId)
            Mainloop.source_remove(this._wheelCommitId);
        if (this._wheelReadoutId)
            Mainloop.source_remove(this._wheelReadoutId);
        this._wheelCommitId = null;
        this._wheelReadoutId = null;
        if (save)
            return this._commitWheel();
        this._wheelValue = null;
        return false;
    },

    _styleDetails: function(enabled) {
        // The label is private to Cinnamon. Fall back to the regular themed
        // tooltip if its implementation changes.
        const label = this._applet_tooltip && this._applet_tooltip._tooltip;
        if (!label || typeof label.set_style !== 'function' || typeof label.get_style !== 'function')
            return;
        if (enabled && label !== this._styledLabel) {
            this._originalTipStyle = label.get_style();
            label.set_style(DETAILS_STYLE);
            this._styledLabel = label;
        } else if (!enabled && label === this._styledLabel) {
            label.set_style(this._originalTipStyle);
            this._styledLabel = null;
        }
    },

    _updateSpectrumTooltip: function() {
        // While CAVA is missing the installer owns the tooltip, even when
        // details are disabled. Keep its guidance until detection succeeds.
        if (this._removed || !this._cavaReady)
            return;
        this._styleDetails(this._showTooltip || !!this._wheelReadoutId);
        if (this._wheelReadoutId) {
            const value = this._wheelValue ?? this._sensitivity;
            this.set_applet_tooltip(this._("Sensitivity: %s").replace('%s', value + '%'));
            return;
        }
        if (!this._showTooltip) {
            this.set_applet_tooltip('');
            return;
        }

        // Reuse the labels in the settings menu, including future skins.
        const options = this._settings.getOptions('skin_picker') || {};
        const label = Object.keys(options).find(key => options[key] === this._skin);
        const skin = label ? this._(label) : this._("Unknown skin");
        const cava = this._cavaVersion
            ? 'CAVA ' + this._cavaVersion
            : this._("CAVA (version unknown)");
        const bars = this._("%s bars").replace('%s', this._analysisCount());
        const mode = this._splitStereo()
            ? '  ·  ' + this._(this._channelMode === 'treble' ? 'Stereo – Treble center' : 'Stereo – Bass center')
            : '';
        const sensitivity = this._("Sensitivity: %s").replace('%s', this._sensitivity + '%');
        const balances = this._settings.getOptions('frequency_balance') || {};
        const preset = Object.keys(balances).find(key => balances[key] === this._frequencyBalance);
        const balance = preset ? this._(preset) : this._("Original");
        const fps = this._("%s FPS").replace('%s', this._fps);
        this.set_applet_tooltip(
            'Audio Spectrum ' + this._metadata.version + '  ·  ' + cava + '\n' +
            skin + '  ·  ' + bars + mode + '\n' +
            sensitivity + '  ·  ' + fps + '  ·  ' + balance);
    },

    _splitStereo: function() {
        return this._barCount >= 60 &&
            (this._channelMode === 'treble' || this._channelMode === 'bass');
    },

    _clearLevels: function() {
        const n = this._analysisCount();
        this._bars = new Array(n).fill(0);
        this._targets = new Array(n).fill(0);
        this._peaks = new Array(n).fill(0);
        this._peakHoldUntil = new Array(n).fill(0);
    },

    _onChannelModeChanged: function() {
        if (this._barCount >= 60)
            this._syncBars('channels');
        else
            this._updateSpectrumTooltip();
    },

    _analysisCount: function() {
        const factor = SKIN_BAND_FACTORS[this._skin] || 1;
        const sides = this._splitStereo() ? 2 : 1;
        return sides * Math.max(1, Math.round(this._barCount * factor / sides));
    },

    _cavaBands: function() {
        const split = this._splitStereo();
        let count = this._analysisCount() / (split ? 2 : 1);
        if (this._skin === 'electriccoral')
            count = Math.max(split ? WIDE_STEREO_MIN_BANDS : WIDE_MIN_BANDS, count);
        return this._legacyCava ? Math.min(count, LEGACY_BANDS_PER_CHANNEL) : count;
    },

    _onSkinChanged: function() {
        if (this._bars.length !== this._analysisCount()) {
            this._syncBars('skin');
            return;
        }
        this._updateSpectrumTooltip();
        this._updateWidth();
        this._drawingArea.queue_repaint();
    },

    _onPanelColorModeChanged: function() {
        if (this._drawingArea)
            this._drawingArea.queue_repaint();
    },

    _onSensitivityChanged: function() {
        this._finishWheel(false);
        this._updateSpectrumTooltip();
        this._restartCava();
    },

    _onFrequencyBalanceChanged: function() {
        this._updateSpectrumTooltip();
        this._restartCava();
    },

    _onFpsChanged: function() {
        this._updateSpectrumTooltip();
        this._restartCava();
    },

    _onGravityChanged: function() {
        // Fall speed is consumed directly by the animation loop.
        // No CAVA restart is required.
    },

    _onBarCountChanged: function() {
        this._syncBars('bars');
    },

    _syncBars: function(reason) {
        this._updateSpectrumTooltip();
        this._clearLevels();

        this._updateWidth();
        this._drawingArea.queue_repaint();
        if (reason !== 'channels' || this._streamBands !== this._cavaBands() ||
            this._cavaRestartInProgress)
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
        const bands = this._cavaBands();
        let rawBarCount = bands * 2;
        let sensitivity = this._sensitivity;
        let fps = this._fps;

        templateFile.load_contents_async(null, (source, result) => {
            try {
                let [, contents] = source.load_contents_finish(result);

                if (this._removed || !this._cavaReady || this._cavaRestartPending) {
                    this._finishCavaRestart();
                    return;
                }

                contents = ByteArray.toString(contents);

                // CAVA counts both channels, including bands grouped for Wide Boys.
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
                contents = contents.replace(
                    /^\[eq\]\s*\n(?:\d+\s*=[^\n]*\n?)+/m,
                    section => spectrumEqualizer(section, this._legacyCava, bands, this._frequencyBalance,
                        this._analysisCount() < this._barCount)
                );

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

                            if (this._removed || !this._cavaReady || this._cavaRestartPending) {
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
                            this._targets.fill(0);
                            this._streamBands = bands;
                            this._startCava(runtimeConfig);
                            this._finishCavaRestart();

                        } catch (e) {
                            if (!this._process && !this._cavaRestartPending)
                                this._streamEnded(this._stream);
                            global.logError(
                                "Audio Spectrum: could not update CAVA: " + e
                            );
                            this._finishCavaRestart();
                        }
                    }
                );

            } catch (e) {
                if (!this._process && !this._cavaRestartPending)
                    this._streamEnded(this._stream);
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
        this._finishWheel(false);
        const defaults = {
            bar_count: 60,
            channel_mode: 'combined',
            stereo_separator: true,
            wheel_sensitivity: false,
            frequency_balance: "original",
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
            show_tooltip: true,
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
        this._syncWheel();
        this._syncBars('reset');
        this._updateHeight();

        if (this._drawingArea)
            this._drawingArea.queue_repaint();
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

    _cancelRecovery: function(reset) {
        if (this._recoveryId) {
            Mainloop.source_remove(this._recoveryId);
            this._recoveryId = null;
        }
        if (this._retryItem) {
            this._retryItem.destroy();
            this._retryItem = null;
        }
        if (reset)
            this._recoveryAttempts = 0;
    },

    _streamEnded: function(stream) {
        if (this._removed || stream !== this._stream)
            return;
        this._stream = null;
        this._targets.fill(0);
        this._lastSignalUs = null;
        const process = this._process;
        this._process = null;
        if (process)
            process.force_exit();
        if (!this._cavaReady || !this._cavaPath || this._recoveryId || this._retryItem)
            return;
        this._streamFailed = true;
        const delays = [1000, 3000, 10000];
        const attempts = this._recoveryAttempts || 0;
        if (attempts >= delays.length) {
            this._retryItem = this._addMenuAction(this._("Restart CAVA"), 'view-refresh-symbolic', () => {
                this._cancelRecovery(true);
                if (!this._removed)
                    this._detectCava(0);
            });
            return;
        }
        this._recoveryAttempts = attempts + 1;
        this._recoveryId = Mainloop.timeout_add(delays[attempts], () => {
            this._recoveryId = null;
            if (!this._removed && this._streamFailed && !this._versionProbe && !this._versionCheckId)
                this._detectCava(0);
            return GLib.SOURCE_REMOVE;
        });
    },

    _startCava: function(config) {
        this._cancelRecovery(false);
        try {
            this._process = Gio.Subprocess.new(
                [this._cavaPath, '-p', config],
                Gio.SubprocessFlags.STDOUT_PIPE
            );

            this._stream = new Gio.DataInputStream({
                base_stream: this._process.get_stdout_pipe()
            });

            this._streamFailed = false;
            this._healthyAfter = GLib.get_monotonic_time() + 30000000;
            this._readLine(this._stream);
        } catch (e) {
            this._streamEnded(this._stream);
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
                        if (this._recoveryAttempts && GLib.get_monotonic_time() >= this._healthyAfter)
                            this._recoveryAttempts = 0;
                        if (line.length > 0 && (!this._streamBands || this._streamBands === this._cavaBands()))
                            this._parse(line);

                        this._readLine(stream);
                    } else {
                        this._streamEnded(stream);
                    }

                } catch (e) {
                    if (
                        stream === this._stream &&
                        !this._removed
                    ) {
                        this._streamEnded(stream);
                        global.logError(
                            'Audio Spectrum: error reading from CAVA: ' + e
                        );
                    }
                }
            }
        );
    },

    _parse: function(line) {
        // CAVA's raw ASCII levels are integers in [0, 100]. A silent frame
        // needs no split, conversion, or allocation of per-band arrays.
        if (!/[1-9]/.test(line)) {
            if (this._animationId && this._lastSignalUs !== null) {
                this._targets.fill(0);
                this._lastSignalUs = null;
            }
            return;
        }

        let signal = false;
        let values = line
            .toString()
            .trim()
            .split(';')
            .map(Number);

        // CAVA outputs stereo spectrum data as:
        // left-channel bands followed by right-channel bands.
        //
        // Combined uses the stronger magnitude, avoiding phase cancellation.
        let channelBars = Math.floor(values.length / 2);
        if (channelBars === 0)
            return;

        // Wide Boys keeps each channel’s strongest band per column
        // before smoothing. Legacy CAVA may instead need one pair stretched
        // across multiple columns. Normal displays map one pair per column.
        const split = this._splitStereo();
        const columns = split ? this._bars.length / 2 : this._bars.length;
        const group = this._skin === 'electriccoral' && channelBars > columns;
        for (let i = 0; i < columns; i++) {
            const first = group ? Math.ceil(i * channelBars / columns) :
                channelBars < columns ? Math.floor(i * channelBars / columns) : i;
            const end = group ? Math.ceil((i + 1) * channelBars / columns) : first + 1;
            let left = 0, right = 0;
            for (let band = first; band < end; band++) {
                // Raw CAVA order is high to low on the left, low to high on the right.
                left = Math.max(left, values[channelBars - 1 - band] || 0);
                right = Math.max(right, values[channelBars + band] || 0);
            }
            if (split) {
                const index = this._channelMode === 'treble' ? i : columns - 1 - i;
                this._targets[index] = Math.min(100, left);
                this._targets[2 * columns - 1 - index] = Math.min(100, right);
            } else {
                this._targets[i] = Math.min(100, Math.max(left, right));
            }
            if (left > 0 || right > 0)
                signal = true;
        }

        if (!signal)
            return;
        this._lastSignalUs = GLib.get_monotonic_time();
        if (!this._animationId && !this._removed && this._cavaReady) {
            // Paint immediately, including short transients between timer ticks.
            if (this._animate()) {
                this._animationId = Mainloop.timeout_add(ANIMATION_INTERVAL_MS,
                    this._animate.bind(this));
            }
        }
    },

    _animate: function() {
        if (this._removed || !this._cavaReady) {
            this._animationId = null;
            return GLib.SOURCE_REMOVE;
        }
        if (this._lastSignalUs !== null &&
            GLib.get_monotonic_time() - this._lastSignalUs >= STALE_FRAME_US) {
            this._targets.fill(0);
            this._lastSignalUs = null;
        }
        const now = Date.now();
        let moving = false;
        for (let i = 0; i < this._bars.length; i++) {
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

            // Keep animating until the selected hold and peak decay finish.
            if (target > this._peaks[i]) {
                this._peaks[i] = target;

                if (this._peakHold > 0) {
                    this._peakHoldUntil[i] =
                        now + this._peakHold;
                } else {
                    this._peaks[i] = 0;
                }
            } else if (now > this._peakHoldUntil[i]) {
                // Let the peak marker fall slowly after the hold time
                this._peaks[i] = Math.max(
                    0,
                    this._peaks[i] - 2
                );
            }

            if (target > 0 || this._bars[i] > 0 || this._peaks[i] > 0)
                moving = true;
        }

        // Include the last, fully settled frame so static artwork stays visible.
        this._drawingArea.queue_repaint();
        if (moving)
            return GLib.SOURCE_CONTINUE;

        this._animationId = null;
        this._lastSignalUs = null;
        return GLib.SOURCE_REMOVE;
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

    _visualBounds: function(fullHeight) {
        // The DrawingArea occupies the full panel height. The actual
        // visualizer may use a smaller region in Manual mode.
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

        return [visualY, height];
    },

    _draw: function(area) {
        let cr = area.get_context();
        let width = area.width;
        let fullHeight = area.height;
        const [visualY, height] = this._visualBounds(fullHeight);
        const light = this._usesLightPanelStyle();
        try {
            if (!this._splitStereo()) {
                this._drawChannel(cr, 0, visualY, width, height, light, this._barCount, 0, this._bars.length);
                return;
            }
            const half = width / 2;
            const levels = this._bars.length / 2;
            const bars = Math.floor(this._barCount / 2);
            const gap = this._stereoSeparator ? 2 : 0;
            for (let side = 0; side < 2; side++) {
                this._drawChannel(cr, side * (half + gap), visualY, half, height,
                    light, bars, side * levels, levels, gap);
            }
            if (gap) {
                const shade = light ? 0 : 1;
                cr.setSourceRGBA(shade, shade, shade, 0.30);
                cr.rectangle(Math.floor(half), visualY + 1, 1, Math.max(1, height - 2));
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    },

    _drawChannel: function(cr, x0, y0, width, height, lightPanel, barCount, start, levels, gapInset = 0) {
        cr.save();
        cr.translate(x0, y0);
        if (gapInset && width > gapInset)
            cr.scale((width - gapInset) / width, 1);
        cr.rectangle(0, 0, width, height);
        cr.clip();
        cr.setSourceRGBA(0, 0, 0, 0);
        cr.paint();
        this._paintSkin(cr, width, height, lightPanel, barCount, start, levels);
        cr.restore();
    },

    _paintSkin: function(cr, width, height, lightPanel, barCount, start, levels) {
        let gap = this._separator;

        let barWidth = this._barWidth;
        let totalWidth =
            barWidth * barCount
            + gap * (barCount - 1);

        let offset = Math.max(
            0,
            (width - totalWidth) / 2
        );

        // Wide Boys already has one level per column. Pulse groups at draw time.
        if (this._skin === "electriccoral" || this._skin === "pulse") {
            const coral = this._skin === "electriccoral";
            const count = coral ? levels :
                Math.max(1, Math.min(Math.round(barCount * 0.75), Math.floor(width / 3)));
            const pitch = width / count;
            const rows = Math.max(1, Math.floor(height / 3));
            const cell = Math.min(2, height);
            const mid = height / 2;
            const pen = Math.min(1.5, height, width);
            const palette = lightPanel
                ? [0x740f26, 0xaf1026, 0xb7310d, 0x994300, 0x785000, 0x593813, 0x32182c]
                : [0xb3223b, 0xff3549, 0xff6441, 0xffa521, 0xffce42, 0xfff1c8, 0xf5fbff];
            if (!coral) {
                cr.setLineCap(Cairo.LineCap.ROUND);
                cr.setLineWidth(pen);
            }
            for (let j = 0; j < count; j++) {
                const first = coral ? j : Math.floor(j * barCount / count);
                const end = coral ? j + 1 : Math.floor((j + 1) * barCount / count);
                let level = this._bars[start + first];
                let peak = this._peakHold > 0 ? this._peaks[start + first] : 0;
                for (let i = first + 1; i < end; i++) {
                    level = Math.max(level, this._bars[start + i]);
                    if (this._peakHold > 0) peak = Math.max(peak, this._peaks[start + i]);
                }
                if (coral) {
                    const inset = pitch >= 6 ? 1 : 0;
                    const x = Math.round(j * pitch) + inset;
                    const w = Math.max(1, Math.round((j + 1) * pitch) - x - (pitch >= 3 ? 1 : 0));
                    const lit = Math.min(rows, Math.round(level * rows / 100));
                    const held = Math.min(rows, Math.round(peak * rows / 100));
                    // A fixed minimum span keeps a lone cell red.
                    for (let k = 0; k < Math.max(lit, held); k++) {
                        if (k < lit) {
                            const pos = 6 * k / Math.max(3, lit - 1);
                            const n = Math.min(5, Math.floor(pos));
                            const frac = pos - n;
                            const a = palette[n], b = palette[n + 1];
                            const channel = shift => (((a >> shift) & 255) * (1 - frac) +
                                ((b >> shift) & 255) * frac) / 255;
                            cr.setSourceRGBA(channel(16), channel(8), channel(0), 1);
                        } else if (held === k + 1) {
                            if (lightPanel) cr.setSourceRGBA(0.15, 0.1, 0.24, 1);
                            else cr.setSourceRGBA(1, 0.85, 0.55, 1);
                        } else continue;
                        cr.rectangle(x, height - 3 * k - cell, w, cell);
                        cr.fill();
                    }
                } else {
                    const x = Math.floor((j + 0.5) * pitch) + (lightPanel ? 0.5 : 0);
                    if (level > 0) {
                        const half = Math.max(0, (height * level / 100 - pen) / 2);
                        if (lightPanel) cr.setSourceRGBA(0.43, 0.17, 0, 1);
                        else cr.setSourceRGBA(1, 180 / 255, 73 / 255, 1);
                        cr.moveTo(x, mid - half);
                        cr.lineTo(x, mid + half);
                        cr.stroke();
                    }
                    const marker = (height * peak / 100 - pen) / 2;
                    if (marker > Math.max(0, (height * level / 100 - pen) / 2) + pen) {
                        if (lightPanel) cr.setSourceRGBA(0.24, 0.07, 0, 1);
                        else cr.setSourceRGBA(1, 0.93, 0.75, 1);
                        for (const sign of [-1, 1]) {
                            cr.moveTo(x, mid + sign * marker);
                            cr.lineTo(x, mid + sign * marker);
                        }
                        cr.stroke();
                    }
                }
            }
            return;
        }

        // VU Meter: a single horizontal level meter
        if (this._skin === "vu") {
            // Mirror the whole scale, including the gradient and peak marker.
            const reverse = this._channelMode === 'treble' ? start > 0 : start === 0;
            if (this._splitStereo() && reverse) {
                cr.translate(width, 0);
                cr.scale(-1, 1);
            }
            let vuSum = 0;
            let vuPeak = 0;

            for (let v = 0; v < barCount; v++) {
                vuSum += this._bars[start + v] / 100;

                vuPeak = Math.max(
                    vuPeak,
                    this._peaks[start + v] / 100
                );
            }

            // Average level instead of maximum level
            let vuLevel =
                Math.min(
                    1,
                    (vuSum / Math.max(1, barCount)) * 2.5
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

        for (let i = 0; i < barCount; i++) {

            let value = this._bars[start + i] / 100;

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

                if (this._peaks[start + i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[start + i] / 100) * rows));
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

                if (this._peaks[start + i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[start + i] / 100) * rows));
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

                if (this._peaks[start + i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[start + i] / 100) * rows));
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

                if (this._peaks[start + i] > 0) {
                    let peakY = height - (this._peaks[start + i] / 100) * height;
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

                if (this._peaks[start + i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[start + i] / 100) * rows));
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

                if (this._peaks[start + i] > 0) {
                    let peakRow = Math.max(1, Math.ceil((this._peaks[start + i] / 100) * rows));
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
                          barCount,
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
                          (barCount - 1) /
                          Math.max(1, points - 1)
                      );

                      let level =
                          this._bars[start + index] / 100;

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
                              p * (barCount - 1) /
                              Math.max(1, points - 1)
                          );
                          let level = this._bars[start + index] / 100;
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
                          (barCount - 1) /
                          Math.max(1, points - 1)
                      );

                      let level =
                          this._bars[start + index] / 100;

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

                  for (let q = 0; q < barCount; q++) {
                      oscPeak = Math.max(
                          oscPeak,
                          this._peaks[start + q] / 100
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

                  if (this._peaks[start + i] > 0) {
                      let peakSegment = Math.floor(
                          (this._peaks[start + i] / 100) *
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
                if (this._peaks[start + i] > 0) {
                    let peakY =
                        height -
                        (this._peaks[start + i] / 100) * height;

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
                fireWidth * barCount +
                fireGap * (barCount - 1);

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
            if (this._peaks[start + i] > 0) {
                let peakY =
                    height -
                    (this._peaks[start + i] / 100) * height;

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
                spectrumWidth * barCount +
                spectrumGap * (barCount - 1);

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
            if (this._peaks[start + i] > 0) {
                let peakY =
                    height -
                    (this._peaks[start + i] / 100) * height;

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
                if (this._peaks[start + i] > 0) {
                    let peakY =
                        height -
                        (this._peaks[start + i] / 100) * height;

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
                    Math.min(barCount, Math.floor(width / 3))
                );

                let step = width / Math.max(1, points - 1);

                // Return the Y position for each point.
                // Leave a small top margin so the glow is not clipped.
                function neonY(p) {
                    let index = Math.floor(
                        p * (barCount - 1) /
                        Math.max(1, points - 1)
                    );

                    let level = Math.max(
                        0,
                        Math.min(1, this._bars[start + index] / 100)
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
                    neonPitch * (barCount - 1) + neonWidth;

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
            if (this._peaks[start + i] > 0) {
                let peakY =
                    height - (this._peaks[start + i] / 100) * height;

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

    },

    on_panel_height_changed: function(panelHeight) {
        this._availablePanelHeight = panelHeight;
        this._updateHeight();
    },

    _cancelHighlightTimer: function() {
        if (this._highlightTimerId) {
            Mainloop.source_remove(this._highlightTimerId);
            this._highlightTimerId = null;
        }
    },

    // Cinnamon calls highlight(true) on selection and highlight(false) on
    // deselection or close. Only the first request per selection starts a timer.
    highlight: function(requested) {
        if (this._removed || requested === this._highlightRequested)
            return;

        this._highlightRequested = requested;
        if (!requested) {
            this._cancelHighlightTimer();
            this.actor.change_style_pseudo_class("highlight", false);
            return;
        }

        this.actor.change_style_pseudo_class("highlight", true);
        this._highlightTimerId = Mainloop.timeout_add(HIGHLIGHT_DURATION_MS, () => {
            this._highlightTimerId = null;
            if (!this._removed && this._highlightRequested) {
                this.actor.change_style_pseudo_class("highlight", false);
            }
            return GLib.SOURCE_REMOVE;
        });
    },

    on_applet_removed_from_panel: function(deleteConfig) {
        if (this._removed)
            return;
        this._finishWheel(!deleteConfig);
        if (this._wheelSignal) {
            this.actor.disconnect(this._wheelSignal);
            this._wheelSignal = null;
        }
        this._removed = true;
        this._cancelHighlightTimer();
        if (this._menuSignal)
            this._applet_context_menu.disconnect(this._menuSignal);
        this._clearCavaWatches();
        this._closeInstallDialog();
        this._clearUpdateCheck();
        this._cavaRestartPending = false;
        if (this._versionCheckId) {
            Mainloop.source_remove(this._versionCheckId);
            this._versionCheckId = null;
        }
        this._cancelProbe('_versionProbe');
        this._cancelRecovery(true);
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
        if (this._settings && typeof this._settings.finalize === 'function')
            this._settings.finalize();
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
