// Battery Conservation Mode: one-click switch for Lenovo battery conservation
// mode (ideapad_laptop driver), with an on/off indicator in the panel.

const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const ModalDialog = imports.ui.modalDialog;
const Dialog = imports.ui.dialog;
const Settings = imports.ui.settings;
const Main = imports.ui.main;
const Util = imports.misc.util;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gettext = imports.gettext;

const UUID = "conservation-mode@koorya";
const DRIVER_DIR = "/sys/bus/platform/drivers/ideapad_acpi";
const POWER_SUPPLY_DIR = "/sys/class/power_supply";
const RULE_FILE = "/etc/udev/rules.d/90-ideapad-conservation-mode.rules";
const HELPER = "conservation-mode-helper.sh";
const POLL_SECONDS = 10;
const PKEXEC_DISMISSED = 126;
// The firmware holds the charge around the limit, give or take a percent or two.
const OVER_LIMIT_MARGIN = 3;

const ICON_ON = "icons/conservation-on-symbolic.svg";
const ICON_OFF = "icons/conservation-off-symbolic.svg";
const ICON_OVER = "icons/conservation-over-symbolic.svg";
const ICON_UNAVAILABLE = "dialog-warning-symbolic";

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(str) {
    return Gettext.dgettext(UUID, str);
}

// ---- Asynchronous file helpers (all errors resolve to null / false) ----

function readText(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).load_contents_async(null, (file, res) => {
            try {
                let [, data] = file.load_contents_finish(res);
                resolve(new TextDecoder().decode(data).trim());
            } catch (e) {
                resolve(null);
            }
        });
    });
}

function queryInfo(path, attributes) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).query_info_async(attributes, Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (file, res) => {
                try {
                    resolve(file.query_info_finish(res));
                } catch (e) {
                    resolve(null);
                }
            });
    });
}

async function exists(path) {
    return (await queryInfo(path, "standard::type")) !== null;
}

async function canWrite(path) {
    let info = await queryInfo(path, "access::can-write");
    return info !== null && info.get_attribute_boolean("access::can-write");
}

function nextFiles(enumerator) {
    return new Promise((resolve, reject) => {
        enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, null, (en, res) => {
            try {
                resolve(en.next_files_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

// Names of the entries of a directory; empty if it does not exist.
function listDir(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).enumerate_children_async("standard::name",
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null, async (file, res) => {
                let names = [];
                try {
                    let enumerator = file.enumerate_children_finish(res);
                    let infos;
                    while ((infos = await nextFiles(enumerator)).length > 0)
                        names.push(...infos.map(info => info.get_name()));
                    enumerator.close_async(GLib.PRIORITY_DEFAULT, null, null);
                } catch (e) {
                    // directory missing: driver not loaded, no power supplies
                }
                resolve(names);
            });
    });
}

// sysfs attributes cannot be replaced through a temporary file, so write in place.
function writeInPlace(path, text) {
    return new Promise((resolve, reject) => {
        Gio.File.new_for_path(path).open_readwrite_async(GLib.PRIORITY_DEFAULT, null, (file, res) => {
            let stream;
            try {
                stream = file.open_readwrite_finish(res);
            } catch (e) {
                reject(e);
                return;
            }
            let bytes = new GLib.Bytes(new TextEncoder().encode(text));
            stream.get_output_stream().write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, null, (out, res2) => {
                let error = null;
                try {
                    out.write_bytes_finish(res2);
                } catch (e) {
                    error = e;
                }
                stream.close_async(GLib.PRIORITY_DEFAULT, null, () => {
                    if (error)
                        reject(error);
                    else
                        resolve();
                });
            });
        });
    });
}

// ---- Hardware lookups ----

// conservation_mode lives in the ideapad_acpi device directory, usually
// VPC2004:00, but the instance number is not guaranteed.
async function findControlFile() {
    for (let name of await listDir(DRIVER_DIR)) {
        let path = `${DRIVER_DIR}/${name}/conservation_mode`;
        if (await exists(path))
            return path;
    }
    return null;
}

async function findChargeThresholdFile() {
    for (let name of await listDir(POWER_SUPPLY_DIR)) {
        let path = `${POWER_SUPPLY_DIR}/${name}/charge_control_end_threshold`;
        if (await exists(path))
            return path;
    }
    return null;
}

// The laptop battery, not a mouse or keyboard battery (those have scope "Device").
// Returns { capacity, status, plugged } or null.
async function readBattery() {
    let supplies = (await listDir(POWER_SUPPLY_DIR)).map(name => `${POWER_SUPPLY_DIR}/${name}`);
    let types = await Promise.all(supplies.map(dir => readText(`${dir}/type`)));

    let battery = null, capacity = NaN;
    for (let i = 0; i < supplies.length && !battery; i++) {
        if (types[i] !== "Battery" || await readText(`${supplies[i]}/scope`) === "Device")
            continue;
        capacity = parseInt(await readText(`${supplies[i]}/capacity`));
        if (!isNaN(capacity))
            battery = supplies[i];
    }
    if (!battery)
        return null;

    let status = await readText(`${battery}/status`) || "";
    let mains = supplies.filter((dir, i) => types[i] === "Mains");
    let online = await Promise.all(mains.map(dir => readText(`${dir}/online`)));
    let plugged = mains.length > 0 ? online.includes("1") : status !== "Discharging";
    return { capacity, status, plugged };
}

function showMessage(title, description, buttons) {
    let dialog = new ModalDialog.ModalDialog();
    dialog.contentLayout.add_child(new Dialog.MessageDialogContent({ title, description }));
    dialog.setButtons(buttons.map(b => ({
        label: b.label,
        key: b.key,
        default: b.default,
        action: () => {
            dialog.destroy();
            if (b.action) b.action();
        },
    })));
    dialog.open();
    return dialog;
}

class ConservationModeApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this._dir = metadata.path;
        this._helper = `${metadata.path}/${HELPER}`;
        this._path = null;
        this._on = null;
        this._writable = false;
        this._removed = false;
        this._refreshing = null;
        this._refreshAgain = false;
        this._clickBusy = false;

        this.settings = new Settings.AppletSettings(this, UUID, instanceId);
        this.settings.bind("charge-limit", "_chargeLimit", () => this._refresh());

        this._setupItem = new PopupMenu.PopupMenuItem(_("Set up switching without a password"));
        this._setupItem.connect("activate", () => this._installRule(null));
        this._applet_context_menu.addMenuItem(this._setupItem, 0);

        this._removeItem = new PopupMenu.PopupMenuItem(_("Remove the rule (ask for a password again)"));
        this._removeItem.connect("activate", () => this._removeRule());
        this._applet_context_menu.addMenuItem(this._removeItem, 1);

        this._separator = new PopupMenu.PopupSeparatorMenuItem();
        this._applet_context_menu.addMenuItem(this._separator, 2);

        this.set_applet_icon_symbolic_path(`${this._dir}/${ICON_OFF}`);
        this._refresh();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // Only one refresh runs at a time. A request that arrives meanwhile is merged
    // into one more run after the current one, so the final state is always fresh.
    // The returned promise resolves once the state reflects the request.
    _refresh() {
        if (this._refreshing) {
            this._refreshAgain = true;
            return this._refreshing.then(() => this._refreshing || undefined);
        }
        this._refreshing = this._doRefresh()
            .catch(e => global.logError(`${UUID}: ${e}`))
            .finally(() => {
                this._refreshing = null;
                if (this._refreshAgain && !this._removed) {
                    this._refreshAgain = false;
                    this._refresh();
                }
            });
        return this._refreshing;
    }

    async _doRefresh() {
        if (!this._path || !(await exists(this._path)))
            this._path = await findControlFile();

        let value = this._path ? await readText(this._path) : null;
        let on = value === null ? null : value === "1";
        let writable = on !== null && await canWrite(this._path);
        let ruleInstalled = await exists(RULE_FILE);
        let battery = on ? await readBattery() : null;
        if (this._removed)
            return;

        this._on = on;
        this._writable = writable;

        this._setupItem.actor.visible = on !== null && !writable;
        this._removeItem.actor.visible = ruleInstalled;
        this._separator.actor.visible = this._setupItem.actor.visible || ruleInstalled;

        if (on === null) {
            this.set_applet_icon_symbolic_name(ICON_UNAVAILABLE);
            this.set_applet_tooltip(_("Conservation mode is not available\nClick for details"));
            return;
        }

        let overLimit = on && battery !== null
            && battery.capacity > this._chargeLimit + OVER_LIMIT_MARGIN;

        let icon, tooltip;
        if (overLimit) {
            icon = ICON_OVER;
            tooltip = (battery.plugged
                ? _("Conservation mode: on\nCharge %d%% is above the %d%% limit, unplug the charger")
                : _("Conservation mode: on\nCharge %d%%, discharging to the %d%% limit"))
                .format(battery.capacity, this._chargeLimit);
        } else if (on) {
            icon = ICON_ON;
            tooltip = _("Conservation mode: on, charge limit %d%%").format(this._chargeLimit);
        } else {
            icon = ICON_OFF;
            tooltip = _("Conservation mode: off, charging to 100%");
        }
        this.set_applet_icon_symbolic_path(`${this._dir}/${icon}`);
        if (!writable)
            tooltip += "\n" + _("Right-click to switch without a password");
        this.set_applet_tooltip(tooltip);
    }

    on_applet_clicked() {
        this._onClicked().catch(e => global.logError(`${UUID}: ${e}`));
    }

    async _onClicked() {
        if (this._clickBusy)
            return;
        this._clickBusy = true;
        try {
            await this._refresh();
            if (this._removed)
                return;
            if (this._on === null)
                await this._showIncompatible();
            else if (this._writable)
                await this._write(!this._on);
            else
                this._askSetup(!this._on);
        } finally {
            this._clickBusy = false;
        }
    }

    async _write(on) {
        try {
            await writeInPlace(this._path, on ? "1" : "0");
        } catch (e) {
            Main.notifyError(_("Could not switch battery conservation mode"), e.message);
        }
        await this._refresh();
    }

    _askSetup(target) {
        showMessage(
            _("Switch without a password?"),
            _("Your user is not allowed to change battery conservation mode yet, so every switch would ask for the administrator password.\n\nYou can install a small system rule (udev) once. After that the applet switches the mode with one click, without a password. The rule can be removed later from the applet settings or its right-click menu."),
            [
                { label: _("Cancel"), key: Clutter.KEY_Escape },
                { label: _("Just this time"), action: () => this._runHelper(["set", target ? "1" : "0"]) },
                { label: _("Set up"), default: true, action: () => this._installRule(target) },
            ]);
    }

    _installRule(target) {
        this._runHelper(["install", GLib.get_user_name()], () => {
            if (target !== null && this._writable)
                return this._write(target);
        });
    }

    _removeRule() {
        this._runHelper(["remove"]);
    }

    // pkexec is started from an intermediate shell: when its parent is Cinnamon
    // itself (which is also the polkit agent), it exits without asking.
    _runHelper(args, onSuccess) {
        Util.spawnCommandLineAsyncIO("", (stdout, stderr, exitCode) => {
            this._refresh().then(() => {
                if (this._removed)
                    return;
                if (exitCode === 0) {
                    if (onSuccess)
                        return onSuccess();
                } else if (exitCode !== PKEXEC_DISMISSED) {
                    Main.notifyError(_("Battery conservation mode"),
                        (stderr || "").trim() || _("The administrator action failed (exit code %d).").format(exitCode));
                }
            }).catch(e => global.logError(`${UUID}: ${e}`));
        }, { argv: ["/bin/sh", "-c", 'pkexec /bin/sh "$0" "$@"', this._helper, ...args] });
    }

    async _showIncompatible() {
        let [vendor, version, product, moduleLoaded, thresholdFile] = await Promise.all([
            readText("/sys/class/dmi/id/sys_vendor"),
            readText("/sys/class/dmi/id/product_version"),
            readText("/sys/class/dmi/id/product_name"),
            exists("/sys/module/ideapad_laptop"),
            findChargeThresholdFile(),
        ]);
        if (this._removed)
            return;
        vendor = vendor || "";
        let machine = `${vendor} ${version || product || ""}`.trim() || _("unknown model");

        let lines = [_("This computer (%s) does not provide Lenovo battery conservation mode.").format(machine)];
        if (!/lenovo/i.test(vendor)) {
            lines.push(_("The applet works only on Lenovo laptops that use the ideapad_laptop kernel driver: IdeaPad, Yoga, Legion, ThinkBook, V-series and similar."));
        } else if (!moduleLoaded) {
            lines.push(_("The ideapad_laptop kernel driver is not loaded. Try loading it with:\nsudo modprobe ideapad_laptop"));
        } else {
            lines.push(_("The ideapad_laptop driver is loaded, but this model does not offer the conservation_mode setting."));
        }
        if (thresholdFile)
            lines.push(_("This laptop limits charging through charge_control_end_threshold instead (as ThinkPads do). This applet does not control that setting."));

        showMessage(_("Battery conservation mode is not available"), lines.join("\n\n"),
            [{ label: _("OK"), default: true, key: Clutter.KEY_Escape }]);
    }

    on_settings_install_rule() {
        this._installRule(null);
    }

    on_settings_remove_rule() {
        this._removeRule();
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = 0;
        }
        this.settings.finalize();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new ConservationModeApplet(metadata, orientation, panelHeight, instanceId);
}
