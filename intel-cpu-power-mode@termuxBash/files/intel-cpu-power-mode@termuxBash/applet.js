const Applet = imports.ui.applet;
const Gio = imports.gi.Gio;
const Mainloop = imports.mainloop;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;

const REFRESH_INTERVAL = 5;
const MODES = [
    ["balance_power", "Quiet / battery balanced"],
    ["balance_performance", "Balanced performance"],
    ["performance", "Maximum performance"],
    ["power", "Maximum power saving"]
];
const MODE_ICONS = {
    balance_power: "balance-power.svg",
    balance_performance: "balance-performance.svg",
    performance: "performance.svg",
    power: "power-saver.svg",
    mixed: "mixed.svg",
    unavailable: "unknown.svg"
};

class IntelCpuPowerModeApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this._uuid = metadata.uuid;
        this._appletDir = metadata.path;
        this._script = this._appletDir + "/intel-cpu-mode.sh";
        this._status = "unknown";
        this._busy = false;
        this._refreshTimeout = 0;
        this._iconFile = "";

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this.menu.connect("open-state-changed", (menu, opened) => {
            if (opened) {
                this._rebuildMenu();
                this._refresh();
            }
        });

        this._updateLabel();
        this._refresh();
        this._refreshTimeout = Mainloop.timeout_add_seconds(REFRESH_INTERVAL, () => {
            this._refresh();
            return true;
        });
        this.actor.connect("destroy", () => this._removeRefreshTimeout());
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this._removeRefreshTimeout();
        this.menu.close();
    }

    _removeRefreshTimeout() {
        if (this._refreshTimeout) {
            Mainloop.source_remove(this._refreshTimeout);
            this._refreshTimeout = 0;
        }
    }

    _displayName(mode) {
        const names = {
            balance_power: "Quiet",
            balance_performance: "Balanced",
            performance: "Performance",
            power: "Power saver",
            mixed: "Mixed"
        };
        return names[mode] || "Unavailable";
    }

    _updateLabel() {
        const name = this._displayName(this._status);
        const icon = MODE_ICONS[this._status] || MODE_ICONS.unavailable;
        const iconFile = this._appletDir + "/" + icon;
        if (iconFile !== this._iconFile) {
            this.set_applet_icon_path(iconFile);
            this._iconFile = iconFile;
        }
        this.set_applet_tooltip("Energy-performance preference: " + name);
    }

    _refresh() {
        this._run(["--status"], (success, output, errorText) => {
            if (success) {
                this._status = output.trim();
                this._updateLabel();
                if (errorText)
                    global.logWarning("Intel CPU power profile update failed: " + errorText.trim());
                if (this.menu.isOpen)
                    this._rebuildMenu();
            } else {
                this._status = "unavailable";
                this._updateLabel();
                if (errorText)
                    global.logError("Intel EPP status check failed: " + errorText.trim());
            }
        });
    }

    _run(args, callback) {
        let process;
        try {
            const flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE;
            const launcher = new Gio.SubprocessLauncher({ flags: flags });
            process = launcher.spawnv([this._script].concat(args));
        } catch (e) {
            callback(false, "", e.message);
            return;
        }

        process.communicate_utf8_async(null, null, (proc, result) => {
            try {
                const [, stdout, stderr] = proc.communicate_utf8_finish(result);
                callback(proc.get_successful(), stdout || "", stderr || "");
            } catch (e) {
                callback(false, "", e.message);
            }
        });
    }

    _rebuildMenu() {
        this.menu.removeAll();
        const current = new PopupMenu.PopupMenuItem(
            "Current: " + this._displayName(this._status),
            { reactive: false }
        );
        this.menu.addMenuItem(current);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        for (const [mode, label] of MODES) {
            const item = new PopupMenu.PopupMenuItem(label);
            if (mode === this._status)
                item.setShowDot(true);
            item.connect("activate", () => this._setMode(mode));
            this.menu.addMenuItem(item);
        }
    }

    _setMode(mode) {
        if (this._busy)
            return;
        this._busy = true;
        this.set_applet_tooltip("Applying CPU mode...");
        this._run(["--set", mode], (success, output, errorText) => {
            this._busy = false;
            if (!success) {
                Main.notify("Intel CPU Energy Mode", (errorText || "Could not apply the CPU mode.").trim());
                this._refresh();
                return;
            }
            this._refresh();
        });
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new IntelCpuPowerModeApplet(metadata, orientation, panelHeight, instanceId);
}
