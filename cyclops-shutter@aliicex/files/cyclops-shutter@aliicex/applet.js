const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Gtk = imports.gi.Gtk;
const Mainloop = imports.mainloop;

const UUID = "cyclops-shutter@aliicex";
const SUDOERS_PATH = "/etc/sudoers.d/cyclops-shutter";
const MARKER_PATH = "/etc/cyclops-shutter.nopasswd";

class CyclopsShutterApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);
        this.metadata = metadata;
        Gtk.IconTheme.get_default().append_search_path(`${metadata.path}/icons`);

        this.settings = new Settings.AppletSettings(this, UUID, instance_id);
        this.settings.bind("disable-on-startup", "disableOnStartup", null);
        this.settings.bind("notify-on-toggle", "notifyOnToggle", null);
        this.settings.bind("toggle-keybinding", "toggleKeybinding", () => this._updateKeybinding());
        this.settings.bind("poll-interval", "pollInterval", () => this._restartPollLoop());

        this.isEnabled = false;
        this._isBusy = false;
        this._isPasswordless = false;

        this._buildContextMenu();
        this._updateKeybinding();

        this._checkState((enabled) => {
            if (this.disableOnStartup && enabled) {
                this._setWebcamState(false, true);
            } else {
                this._updateUI(enabled);
            }
        });

        this._startPollLoop();
    }

    _buildContextMenu() {
        this._passwordlessMenuItem = new PopupMenu.PopupMenuItem("Enable Passwordless Toggling...");
        this._passwordlessMenuItem.connect("activate", () => {
            if (this._isPasswordless) {
                this._removePasswordlessRule();
            } else {
                this._installPasswordlessRule();
            }
        });
        this._applet_context_menu.addMenuItem(this._passwordlessMenuItem);
        this._applet_context_menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._applet_context_menu.connect("open-state-changed", (menu, isOpen) => {
            if (isOpen) {
                this._syncPasswordlessState();
            }
        });

        this._syncPasswordlessState();
    }

    _syncPasswordlessState() {
        let allowed = GLib.file_test(MARKER_PATH, GLib.FileTest.EXISTS);
        this._isPasswordless = allowed;
        this._passwordlessMenuItem.label.text = allowed
            ? "Require Password for Toggling..."
            : "Enable Passwordless Toggling...";
    }

    _installPasswordlessRule() {
        let ruleLine = "%sudo ALL=(ALL) NOPASSWD: /usr/sbin/modprobe uvcvideo, /usr/sbin/modprobe -r uvcvideo";

        let cmd = [
            "pkexec", "/bin/sh", "-c",
            `printf '%s\\n' "${ruleLine}" > ${SUDOERS_PATH}.tmp && /usr/sbin/visudo -cf ${SUDOERS_PATH}.tmp && /bin/mv ${SUDOERS_PATH}.tmp ${SUDOERS_PATH} && /bin/chmod 0440 ${SUDOERS_PATH} && /bin/touch ${MARKER_PATH}`
        ];

        this._runCommand(cmd, (success) => {
            if (success) {
                this._syncPasswordlessState();
                Main.notify("Cyclops Shutter", "Passwordless toggling enabled.");
            } else {
                Main.notifyError("Cyclops Shutter", "Failed to enable passwordless toggling.");
            }
        });
    }

    _removePasswordlessRule() {
        let cmd = ["pkexec", "/bin/rm", "-f", SUDOERS_PATH, MARKER_PATH];

        this._runCommand(cmd, (success) => {
            if (success) {
                this._syncPasswordlessState();
                Main.notify("Cyclops Shutter", "Password authentication is now required to toggle.");
            } else {
                Main.notifyError("Cyclops Shutter", "Failed to remove passwordless rule.");
            }
        });
    }

    _updateKeybinding() {
        Main.keybindingManager.removeHotKey(UUID);
        if (this.toggleKeybinding) {
            Main.keybindingManager.addHotKey(
                UUID,
                this.toggleKeybinding,
                () => this.on_applet_clicked()
            );
        }
    }

    _startPollLoop() {
        let interval = this.pollInterval || 5;
        this._pollLoopId = Mainloop.timeout_add_seconds(interval, () => {
            if (!this._isBusy) {
                this._checkState((enabled) => this._updateUI(enabled));
            }
            return true;
        });
    }

    _restartPollLoop() {
        if (this._pollLoopId) {
            Mainloop.source_remove(this._pollLoopId);
            this._pollLoopId = null;
        }
        this._startPollLoop();
    }

    on_applet_clicked() {
        if (this._isBusy) return;
        this._setWebcamState(!this.isEnabled, false);
    }

    _checkState(callback) {
        try {
            let [ok, contents] = GLib.file_get_contents("/proc/modules");
            if (ok) {
                let text = imports.byteArray.toString(contents);
                let loaded = text.split("\n").some(line => line.startsWith("uvcvideo "));
                callback(loaded);
            }
        } catch (e) {
            global.logError(`${UUID}: Failed to read /proc/modules: ${e}`);
            callback(false);
        }
    }

    _setWebcamState(enable, silent) {
        this._isBusy = true;
        if (!enable) {
            // Check whether an application is actively using /dev/video* before unloading
            this._getActiveCameraApps((apps) => {
                if (apps) {
                    this._isBusy = false;
                    Main.notifyError(
                        "Cyclops Shutter",
                        `Cannot close shutter whilst webcam is in use by: ${apps}. Close the application and try again.`
                    );
                } else {
                    this._executeModprobe(false, silent);
                }
            });
        } else {
            this._executeModprobe(true, silent);
        }
    }

    _executeModprobe(enable, silent) {
        let action = enable ? ["modprobe", "uvcvideo"] : ["modprobe", "-r", "uvcvideo"];
        let sudoCmd = ["sudo", "-n", "/usr/sbin/modprobe", ...action.slice(1)];

        this._runCommand(sudoCmd, (success) => {
            if (success) {
                this._onToggleComplete(enable, silent);
            } else {
                let pkexecCmd = ["pkexec", "/usr/sbin/modprobe", ...action.slice(1)];
                this._runCommand(pkexecCmd, (pkSuccess) => {
                    if (pkSuccess) {
                        this._onToggleComplete(enable, silent);
                    } else {
                        this._isBusy = false;
                    }
                });
            }
        });
    }

    _onToggleComplete(enable, silent) {
        this._isBusy = false;
        this._updateUI(enable);
        if (this.notifyOnToggle && !silent) {
            Main.notify(
                "Cyclops Shutter",
                enable ? "Webcam is now ON (Shutter open)" : "Webcam is now OFF (Shutter closed)"
            );
        }
    }

    _getActiveCameraApps(callback) {
        try {
            let proc = Gio.Subprocess.new(
                ["bash", "-c", "ps -o comm= -p $(fuser /dev/video* 2>/dev/null) 2>/dev/null | sort -u | paste -sd ', '"],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    let [, stdout] = p.communicate_utf8_finish(res);
                    callback(stdout ? stdout.trim() : "");
                } catch (e) {
                    callback("");
                }
            });
        } catch (e) {
            callback("");
        }
    }

    _runCommand(argv, callback) {
        try {
            let proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
            proc.wait_async(null, (p, res) => {
                try {
                    p.wait_finish(res);
                    callback(p.get_successful());
                } catch (e) {
                    callback(false);
                }
            });
        } catch (e) {
            callback(false);
        }
    }

    _updateUI(enabled) {
        this.isEnabled = enabled;
        if (enabled) {
            this.set_applet_icon_symbolic_name("cyclops-eye-open-symbolic");
            this.set_applet_tooltip("Cyclops Shutter: Webcam is ON (Click to close shutter)");
        } else {
            this.set_applet_icon_symbolic_name("cyclops-eye-closed-symbolic");
            this.set_applet_tooltip("Cyclops Shutter: Webcam is OFF (Click to open shutter)");
        }
    }

    on_applet_removed_from_panel() {
        Main.keybindingManager.removeHotKey(UUID);
        if (this._pollLoopId) {
            Mainloop.source_remove(this._pollLoopId);
            this._pollLoopId = null;
        }
    }
}

function main(metadata, orientation, panel_height, instance_id) {
    return new CyclopsShutterApplet(metadata, orientation, panel_height, instance_id);
}
