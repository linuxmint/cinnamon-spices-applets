const Applet = imports.ui.applet;
const Cinnamon = imports.gi.Cinnamon;
const Clutter = imports.gi.Clutter;
const Extension = imports.ui.extension;
const Gettext = imports.gettext;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const GnomeSession = imports.misc.gnomeSession;
const Main = imports.ui.main;
const MessageTray = imports.ui.messageTray;
const ModalDialog = imports.ui.modalDialog;
const Pango = imports.gi.Pango;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const SignalManager = imports.misc.signalManager;
const St = imports.gi.St;
const UPowerGlib = imports.gi.UPowerGlib;
const ByteArray = imports.byteArray;

// Cinnamon before 6.8 has no getCurrentExtension()
const Health = Extension.getCurrentExtension
    ? Extension.getCurrentExtension().imports.health
    : require("./health");

const UUID = "diskhealth@manager24.live";

// Whether the user wants the 12-hour or the 24-hour clock is a setting of the desktop
const DESKTOP_SETTINGS = new Gio.Settings({ schema_id: "org.cinnamon.desktop.interface" });

const UDISKS = "org.freedesktop.UDisks2";
const IFACE_DRIVE = UDISKS + ".Drive";
const IFACE_ATA = UDISKS + ".Drive.Ata";
const IFACE_NVME = UDISKS + ".NVMe.Controller";
const IFACE_BLOCK = UDISKS + ".Block";
const IFACE_FILESYSTEM = UDISKS + ".Filesystem";
const IFACE_PARTITION = UDISKS + ".Partition";
// Everything else, such as the progress of a job, does not matter here and changes very often
const USED_INTERFACES = [IFACE_DRIVE, IFACE_ATA, IFACE_NVME, IFACE_BLOCK, IFACE_FILESYSTEM, IFACE_PARTITION];

const TEMPERATURE_LIMITS = [["temp-hdd", "tempHdd"], ["temp-ssd", "tempSsd"], ["temp-nvme", "tempNvme"]];
const TEST_POLL_SECONDS = 20;
const SMALLEST_USB_DRIVE = 100e9;
// Several changes in a row lead to one update
const EVALUATE_DELAY_MS = 300;
const RESCAN_DELAY_MS = 500;
// A check is often so fast that nobody would notice it
const MIN_CHECKING_MS = 800;
// A test that was never seen running is considered over after this time
const TEST_START_GRACE_SECONDS = 120;
const DAY_SECONDS = 86400;
const DEFAULT_SHORT_TEST_MINUTES = 3;
// The user is warned at least this long before the shutdown, and it never follows a test immediately
const SHUTDOWN_WARNING_SECONDS = 600;
const SHUTDOWN_DELAY_SECONDS = 120;
const SMARTCTL_POLL_SECONDS = 60;
// The flag for "not while the computer is suspended" of the session manager
const INHIBIT_SUSPEND = 4;
// More frequent long tests are no use and only strain the drive
const MIN_LONG_TEST_DAYS = 30;
const WEEK_SECONDS = 7 * DAY_SECONDS;
const DRIVE_ICON_SIZE = 24;
const PROGRESS_WIDTH = 420;
// Automatic tests wait a little after the login, so that they do not slow it down
const SCHEDULE_DELAY_SECONDS = 300;
// An internal drive that is gone for this long has really disappeared
const MISSING_DELAY_SECONDS = 10;
const FAILURES_BEFORE_WARNING = 3;
const CABLE_ERRORS_BEFORE_NEXT_WARNING = 10;
// The password dialog can stay open for as long as the user likes
const NO_TIMEOUT = GLib.MAXINT32;

const PERMISSION_FILE = "/etc/polkit-1/rules.d/49-diskhealth-selftest.rules";

// The rule for polkit that lets a user do exactly these things without the password:
// start and stop self-tests, and read the SMART values with smartctl
function permissionRule(user) {
    return `// Created by the Cinnamon applet "Disk Health" (${UUID})
polkit.addRule(function(action, subject) {
    if (subject.user != "${user}" || !subject.local || !subject.active)
        return;
    if (action.id == "org.freedesktop.udisks2.ata-smart-selftest" ||
        action.id == "org.freedesktop.udisks2.nvme-smart-selftest")
        return polkit.Result.YES;
    if (action.id == "org.freedesktop.policykit.exec" &&
        /^\\/usr\\/s?bin\\/smartctl$/.test(action.lookup("program")) &&
        /^\\/usr\\/s?bin\\/smartctl (--json -x|--json -n standby -x|-x|-t short|-t long|-X)( -d sat)? \\/dev\\/(sd[a-z]+|nvme[0-9]+n[0-9]+)$/.test(action.lookup("command_line")))
        return polkit.Result.YES;
});
`;
}

Gettext.bindtextdomain(UUID, GLib.get_home_dir() + "/.local/share/locale");

function _(text) {
    return Gettext.dgettext(UUID, text);
}

function ngettext(singular, plural, n) {
    return Gettext.dngettext(UUID, singular, plural, n);
}

function now() {
    return Math.floor(Date.now() / 1000);
}

// The date in the format of the user's region
function dateText(seconds) {
    return GLib.DateTime.new_from_unix_local(seconds).format("%x");
}

// How many days ago something was, by the calendar
function ageText(seconds) {
    const midnight = time => time.add_seconds(-(time.get_hour() * 3600 + time.get_minute() * 60 + time.get_seconds()));
    const span = midnight(GLib.DateTime.new_now_local()).difference(midnight(GLib.DateTime.new_from_unix_local(seconds)));
    // Rounded, because a day with a change to or from daylight saving time has 23 or 25 hours
    const days = Math.round(span / GLib.TIME_SPAN_DAY);
    if (days <= 0)
        return _("today");
    return days === 1 ? _("yesterday") : ngettext("%d day ago", "%d days ago", days).format(days);
}

// The time as the clock in the panel shows it
function timeText(seconds) {
    const format = DESKTOP_SETTINGS.get_boolean("clock-use-24h") ? "%H:%M" : "%-l:%M %p";
    return GLib.DateTime.new_from_unix_local(seconds).format(format).trim();
}

function prop(proxy, name, fallback) {
    const value = proxy ? proxy.get_cached_property(name) : null;
    return value ? value.deepUnpack() : fallback;
}

// UDisks2 passes paths as zero-terminated byte strings
function bytesToPath(bytes) {
    return ByteArray.toString(bytes).replace(/\0/g, "");
}

function call(proxy, method, parameters, flags = Gio.DBusCallFlags.NONE, timeout = 60000) {
    return new Promise((resolve, reject) => {
        proxy.call(method, parameters, flags, timeout, null, (source, result) => {
            try {
                resolve(source.call_finish(result));
            } catch (e) {
                reject(e);
            }
        });
    });
}

// With INHERIT_FDS, GLib can use posix_spawn(). Otherwise it copies the page tables of the whole desktop
// with fork(), and nothing moves on the screen in the meantime. No files are passed on by this, because
// Cinnamon opens them with "close on exec", and pkexec closes all others.
function startProcess(argv, flags) {
    return Gio.Subprocess.new(argv, flags | Gio.SubprocessFlags.INHERIT_FDS);
}

// Returns the type of a file, or null if it does not exist
function fileType(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).query_info_async("standard::type", Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try {
                    resolve(source.query_info_finish(result).get_file_type());
                } catch (e) {
                    resolve(null);
                }
            });
    });
}

function readLink(path) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).query_info_async("standard::symlink-target", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try {
                    resolve(source.query_info_finish(result).get_symlink_target() || "");
                } catch (e) {
                    resolve("");
                }
            });
    });
}

async function firstFile(paths) {
    for (const path of paths) {
        if (await fileType(path) !== null)
            return path;
    }
    return null;
}

// Creates a folder and the folders above it, if they do not exist yet
async function makeFolder(folder) {
    const make = () => new Promise((resolve, reject) => {
        folder.make_directory_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
            try {
                resolve(source.make_directory_finish(result));
            } catch (e) {
                reject(e);
            }
        });
    });
    try {
        await make();
    } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) || !folder.get_parent())
            throw e;
        await makeFolder(folder.get_parent());
        await make();
    }
}

function remoteError(error) {
    return Gio.DBusError.is_remote_error(error) ? Gio.DBusError.get_remote_error(error) : "";
}

function isCancelledByUser(error) {
    return /NotAuthorized/.test(remoteError(error));
}

function errorText(error) {
    return error.message.replace(/^GDBus\.Error:\S+:\s*/, "");
}

// USB sticks, memory cards, phones, cameras, navigation devices and the like. They have no health data.
// Most of them have removable media. UDisks2 knows some sticks by their name and calls them "thumb",
// and the rest is recognized by its size, which is too small for a hard disk or an SSD of today.
function isPortableStorage(drive) {
    return prop(drive, "MediaRemovable", false) ||
        prop(drive, "MediaCompatibility", []).includes("thumb") ||
        (prop(drive, "ConnectionBus", "") === "usb" && prop(drive, "Size", 0) < SMALLEST_USB_DRIVE);
}

// "Optical" is only set while a disc is inserted
function isOpticalDrive(drive) {
    return prop(drive, "Optical", false) ||
        prop(drive, "MediaCompatibility", []).some(media => media.startsWith("optical"));
}

// Long identifiers in mount points would make the menu very wide
function shortenPath(path) {
    return path.replace(/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "$1…");
}

function readText(path) {
    return new Promise(resolve => Cinnamon.get_file_contents_utf8(path, text => resolve(text ? text.trim() : "")));
}

// "8.0 GT/s PCIe" and "4" are PCIe 3.0 x4
function pcieText(speed, width) {
    const versions = { 2.5: "1.0", 5: "2.0", 8: "3.0", 16: "4.0", 32: "5.0", 64: "6.0" };
    const version = versions[parseFloat(speed)];
    return version && width ? "PCIe %s x%s".format(version, width) : "";
}

// How a drive is connected and how fast, from what the kernel knows about it
async function readConnection(device) {
    const name = GLib.path_get_basename(device);
    const nvme = name.match(/^(nvme\d+)n\d+$/);
    if (nvme) {
        const folder = "/sys/class/nvme/%s/device/".format(nvme[1]);
        const [speed, width, maxSpeed, maxWidth] = await Promise.all(
            ["current_link_speed", "current_link_width", "max_link_speed", "max_link_width"].map(x => readText(folder + x)));
        const current = pcieText(speed, width);
        const possible = pcieText(maxSpeed, maxWidth);
        return current && possible && current !== possible
            ? _("%s (the SSD supports %s)").format(current, possible) : current;
    }

    const target = await readLink("/sys/block/" + name);
    const usb = target.match(/^(?:\.\.\/)*(devices\/.*\/\d+-[\d.]+)\//);
    if (usb) {
        const speed = Number(await readText("/sys/%s/speed".format(usb[1])));
        if (!speed)
            return "USB";
        return speed < 1000 ? _("USB 2.0 (%s Mbit/s)").format(Health.num(speed))
            : _("USB 3 (%s Gbit/s)").format(Health.num(speed / 1000));
    }
    const ata = target.match(/\/ata(\d+)\//);
    if (ata) {
        const speed = parseFloat(await readText("/sys/class/ata_link/link%s/sata_spd".format(ata[1])));
        const version = { 1.5: "I", 3: "II", 6: "III" }[speed];
        return version ? _("SATA %s (%s Gbit/s)").format(version, Health.num(speed, 1)) : "SATA";
    }
    return "";
}

// Gives @container the colors for a light background if the theme uses dark text for @sample
function adaptColors(container, sample) {
    const { red, green, blue } = sample.get_theme_node().get_foreground_color();
    if (0.299 * red + 0.587 * green + 0.114 * blue < 128)
        container.add_style_class_name("diskhealth-light");
    else
        container.remove_style_class_name("diskhealth-light");
}

// A line of the menu that only informs. Themes dim the text of items that are not reactive.
class InfoItem extends PopupMenu.PopupBaseMenuItem {
    constructor() {
        super({ activate: false, hover: false });
        this.actor.can_focus = false;
        this.actor.track_hover = false;
    }
}

// A line over the full width. It does not take part in the columns, which would make the menu wider.
class WideItem extends InfoItem {
    getColumnWidths() {
        return [];
    }

    setColumnWidths() {}
}

// The list of drives. It scrolls if there is not enough room on the screen.
class ScrolledSection extends PopupMenu.PopupMenuSection {
    constructor() {
        super();
        this.actor = new St.ScrollView({ hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC });
        this.actor.add_actor(this.box);
        this.actor._delegate = this;
    }

    // Scrolls as little as possible, but the top of a drive stays visible
    scrollTo(item) {
        const adjustment = this.actor.vscroll.adjustment;
        const top = item.actor.get_allocation_box().y1;
        const bottom = (item.menu.isOpen ? item.menu.actor : item.actor).get_allocation_box().y2;
        const { value, page_size } = adjustment;
        if (top < value || bottom - top > page_size)
            adjustment.set_value(top);
        else if (bottom > value + page_size)
            adjustment.set_value(bottom - page_size);
    }
}

class WideSwitchItem extends PopupMenu.PopupSwitchMenuItem {
    getColumnWidths() {
        return [];
    }

    setColumnWidths() {}
}

function durationText(seconds) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    if (minutes < 90)
        return ngettext("%d minute", "%d minutes", minutes).format(minutes);
    const hours = Math.round(minutes / 60);
    return ngettext("%d hour", "%d hours", hours).format(hours);
}

function newButton(iconName, text, callback) {
    const box = new St.BoxLayout({ style_class: "diskhealth-button-box" });
    box.add_actor(new St.Icon({ icon_name: iconName, icon_type: St.IconType.SYMBOLIC, icon_size: 16 }));
    const label = new St.Label({ text, y_align: Clutter.ActorAlign.CENTER });
    box.add_actor(label);
    const button = new St.Button({ child: box, style_class: "diskhealth-button", can_focus: true, track_hover: true });
    button.textLabel = label;
    button.connect("clicked", callback);
    return button;
}

function newButtonRow(buttons) {
    const row = new St.BoxLayout({ style_class: "diskhealth-buttons" });
    for (const button of buttons)
        row.add_actor(button);
    const item = new WideItem();
    item.addActor(row, { span: -1, expand: true });
    return item;
}

/**
 * One drive in the menu: a summary line that opens the details, the self-tests and the SMART table.
 */
class DriveMenuItem extends PopupMenu.PopupSubMenuMenuItem {
    constructor(applet, disk) {
        super("");
        this._applet = applet;
        this._disk = disk;
        this._showTable = false;
        // What is shown at the moment, so that only changes lead to new widgets
        this._shownProblems = "";
        this._shownLabels = "";
        this._shownTable = "";
        this._values = [];

        this.removeActor(this.label);
        this._icon = new St.Icon({ icon_type: St.IconType.SYMBOLIC, icon_size: DRIVE_ICON_SIZE });
        this._name = new St.Label({ style_class: "diskhealth-name" });
        this._subtitle = new St.Label({ style_class: "diskhealth-dim" });
        this._progressText = new St.Label({ style_class: "diskhealth-dim diskhealth-active" });
        this._progressBar = new St.Widget({ style_class: "diskhealth-progress-bar" });
        this._progress = new St.Bin({
            style_class: "diskhealth-progress",
            child: this._progressBar,
            x_align: St.Align.START,
            width: PROGRESS_WIDTH * global.ui_scale,
        });
        // All columns have a fixed width, so that the menu keeps its size when a drive is opened
        const names = new St.BoxLayout({ vertical: true, style_class: "diskhealth-names" });
        // The row keeps the bar at its own width, otherwise it would be stretched
        this._progressRow = new St.BoxLayout();
        this._progressRow.add_actor(this._progress);
        for (const actor of [this._name, this._subtitle, this._progressText, this._progressRow])
            names.add_actor(actor);

        const newValue = () => new St.Label({ y_expand: true, y_align: Clutter.ActorAlign.CENTER });
        this._status = newValue();
        this._life = newValue();
        this._life.style_class = "diskhealth-life";
        this._temperature = newValue();
        this._temperature.style_class = "diskhealth-temperature";
        this.addActor(this._icon, { span: 0, position: 0 });
        this.addActor(names, { position: 1 });
        this.addActor(this._status, { position: 2 });
        this.addActor(this._life, { position: 3 });
        this.addActor(this._temperature, { position: 4 });
        this.actor.label_actor = this._name;

        this._problems = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._problems);
        this._overview = new St.BoxLayout({ style_class: "diskhealth-overview" });
        this._overviewItem = new WideItem();
        this._overviewItem.addActor(this._overview, { span: -1, expand: true });
        this.menu.addMenuItem(this._overviewItem);
        this._table = this._addGrid(this.menu);

        // The menu has to be closed before the password dialog can appear
        const closing = action => () => {
            applet.menu.close(false);
            action();
        };
        this._shortTest = newButton("media-playback-start-symbolic", "",
            closing(() => applet.startTest([this._disk], "short")));
        this._longTest = newButton("media-playback-start-symbolic", "",
            closing(() => applet.startTest([this._disk], "extended")));
        this._stopTest = newButton("media-playback-stop-symbolic", _("Stop self-test"),
            closing(() => applet.stopTest(this._disk)));
        this._read = newButton("dialog-password-symbolic", _("Read values (password)"),
            closing(() => applet.readWithSmartctl(this._disk)));
        this._enable = newButton("system-run-symbolic", _("Turn on SMART"),
            closing(() => applet.enableSmart(this._disk)));
        this._tests = newButtonRow([this._shortTest, this._longTest, this._stopTest, this._read, this._enable]);
        this.menu.addMenuItem(this._tests);

        this._tableToggle = newButton("view-list-symbolic", "", () => {
            this._showTable = !this._showTable;
            this._updateTable();
            applet.scrollToDrive(this._disk.path);
        });
        this._report = newButton("text-x-generic-symbolic", _("Full report"), closing(() => applet.openReport(this._disk)));
        this._copy = newButton("edit-copy-symbolic", _("Copy"), closing(() => this._copySummary()));
        this.menu.addMenuItem(newButtonRow([this._tableToggle, this._report, this._copy]));

        this._acknowledge = newButton("diskhealth-ok-symbolic", _("I know about these warnings"), () => {
            // This button disappears. If it still had the focus, the whole menu would close.
            this.actor.grab_key_focus();
            applet.acknowledge(this._disk);
        });
        this._acknowledgeRow = newButtonRow([this._acknowledge]);
        this.menu.addMenuItem(this._acknowledgeRow);
    }

    _addGrid(menu) {
        const grid = new St.Widget({
            layout_manager: new Clutter.GridLayout({ column_spacing: 18 * global.ui_scale, row_spacing: 3 * global.ui_scale }),
        });
        const item = new WideItem();
        item.addActor(grid, { span: -1, expand: true });
        menu.addMenuItem(item);
        return grid;
    }

    updateStatus() {
        const checking = this._applet.showsChecking(this._disk);
        const status = this._disk.health.status;
        this._status.set_text(checking ? _("Checking…") : Health.statusText(status));
        this._status.style_class = "diskhealth-status " + (checking ? "diskhealth-active" : "diskhealth-" + status);
    }

    update(disk) {
        this._disk = disk;
        const health = disk.health;
        const progress = this._applet.testProgress(disk);

        this._name.set_text(disk.model);
        this._subtitle.set_text([disk.sizeText, disk.kindText, disk.places.join(", ")].filter(x => x).join(" · "));
        this._icon.set_icon_name(this._applet.iconNameFor(health.status, disk.kind));
        this._icon.style_class = "diskhealth-" + health.status;

        const due = this._applet.dueText(disk);
        this._progressText.visible = progress !== null || due !== "";
        this._progressText.set_text(progress ? progress.text : due);
        this._progressRow.visible = progress !== null && progress.percent !== null;
        if (progress) {
            this._progressBar.set_width(Math.round(PROGRESS_WIDTH * global.ui_scale * Math.max(2, progress.percent || 0) / 100));
        }

        this.updateStatus();
        this._life.set_text(health.life === null ? "" : _("%s%%").format(Health.num(health.life)));
        this._temperature.set_text(health.temp === null ? "" : Health.temperatureText(health.temp));

        this._longTest.textLabel.set_text(_("Long test (about %s)").format(durationText(this._applet.testDuration(disk, "extended"))));
        this._shortTest.textLabel.set_text(_("Short test (about %s)").format(durationText(this._applet.testDuration(disk, "short"))));

        this._updateProblems();
        this._updateOverview();
        this._updateTable();

        const canTest = health.test !== null;
        const buttons = [
            [this._shortTest, canTest && !progress],
            [this._longTest, canTest && !progress],
            [this._stopTest, progress !== null && !progress.finished],
            [this._read, this._applet.needsPassword(disk) && disk.device !== ""],
            [this._enable, disk.canEnable],
            [this._report, disk.device !== ""],
        ];
        for (const [button, visible] of buttons) {
            // A hidden button must not keep the focus, because that would close the whole menu
            if (!visible && global.stage.key_focus === button)
                this.actor.grab_key_focus();
            button.visible = visible;
        }
        this._tests.actor.visible = buttons.slice(0, 5).some(([, visible]) => visible);
        this._acknowledgeRow.actor.visible = this._applet.acknowledgeable(disk).length > 0;
    }

    _updateProblems() {
        const disk = this._disk;
        const lines = disk.health.problems.map(problem => problem.acknowledged
            ? [_("%s (known)").format(problem.text), null] : [problem.text, "diskhealth-" + problem.level]);
        const open = disk.health.problems.filter(x => !x.acknowledged);
        if (open.length)
            lines.push([Health.adviceFor(open), "diskhealth-name"]);
        if (disk.note)
            lines.push([disk.note, null]);

        const shown = JSON.stringify(lines);
        if (shown === this._shownProblems)
            return;
        this._shownProblems = shown;
        this._problems.removeAll();
        for (const [text, styleClass] of lines)
            this._addText(text, styleClass);
    }

    _addText(text, styleClass) {
        const item = new WideItem();
        const label = new St.Label({ text, style_class: "diskhealth-problem" });
        if (styleClass)
            label.add_style_class_name(styleClass);
        label.clutter_text.line_wrap = true;
        label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        item.addActor(label, { span: -1, expand: true });
        this._problems.addMenuItem(item);
    }

    // The rows of the overview as [label, value]
    _rows() {
        const disk = this._disk;
        const health = disk.health;
        const rows = [[_("Status"), Health.statusText(health.status)]];
        const add = (label, value) => {
            if (value !== null && value !== undefined && value !== "")
                rows.push([label, value]);
        };

        if (health.life !== null)
            add(_("Remaining life"), _("%s%%").format(Health.num(health.life)));
        if (health.temp !== null)
            add(_("Temperature"), Health.temperatureText(health.temp));
        if (health.hours !== null)
            add(_("Powered on for"), Health.hoursText(health.hours));
        for (const [label, value] of disk.extraRows)
            add(label, value);
        if (health.test) {
            add(_("Short self-test"), this._lastTestText("short"));
            add(_("Long self-test"), this._lastTestText("extended"));
        }
        if (disk.mounts.length)
            add(_("Used as"), disk.mounts.map(shortenPath).join(", "));
        add(_("Connection"), disk.connection);
        add(_("Device"), disk.device);
        add(_("Firmware"), disk.firmware);
        if (this._applet.showSerial)
            add(_("Serial number"), disk.serial);
        // The time of the last check is at the top of the menu. It only differs for drives that were not reached.
        if (disk.smart && disk.smart.updated && (disk.asleep || disk.failed || this._applet.needsPassword(disk)))
            add(_("Last checked"), dateText(disk.smart.updated) + " " + timeText(disk.smart.updated));
        return rows;
    }

    // Drives only tell the result of the last test, not when it was. So this is what the applet has seen itself.
    _lastTestText(type) {
        const last = (this._applet.stateFor(this._disk).results || {})[type];
        if (!last)
            return _("None recorded");
        return last.status ? _("%s, %s").format(Health.testResult(last.status).text, ageText(last.time)) : ageText(last.time);
    }

    // The overview in two halves side by side, which keeps the menu short
    _updateOverview() {
        const rows = this._rows();
        const labels = JSON.stringify(rows.map(([label]) => label));
        if (labels !== this._shownLabels) {
            this._shownLabels = labels;
            this._buildOverview(rows);
        }
        rows.forEach(([, value], index) => this._values[index].set_text(value));
    }

    _buildOverview(rows) {
        this._overview.destroy_all_children();
        this._values = [];
        const half = Math.ceil(rows.length / 2);
        for (const part of [rows.slice(0, half), rows.slice(half)]) {
            const column = new St.BoxLayout({ vertical: true });
            for (const [label] of part) {
                const row = new St.BoxLayout();
                const value = new St.Label({ style_class: "diskhealth-value" });
                value.clutter_text.line_wrap = true;
                value.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                row.add_actor(new St.Label({ text: label, style_class: "diskhealth-label" }));
                row.add_actor(value);
                column.add_actor(row);
                this._values.push(value);
            }
            this._overview.add_actor(column);
        }
    }

    // The SMART table as rows of { cells, style }
    _tableRows() {
        const disk = this._disk;
        if (disk.type === "nvme")
            return disk.nvmeRows.map(cells => ({ cells, style: null }));
        const rows = (disk.attributes || []).map(a => {
            const failing = Health.attributeFailing(a);
            return {
                cells: [String(a.id), Health.attributeName(a.name), Health.prettyValue(a),
                    a.value, a.worst, a.threshold].map(x => x === -1 ? "–" : String(x)),
                style: failing ? (a.prefail ? "diskhealth-bad" : "diskhealth-caution") : null,
            };
        });
        if (rows.length)
            rows.unshift({
                cells: [_("ID"), _("Name"), _("Reading"), _("Value"), _("Worst"), _("Limit")],
                style: "diskhealth-head",
            });
        return rows;
    }

    _updateTable() {
        const rows = this._tableRows();
        this._tableToggle.visible = rows.length > 0;
        this._tableToggle.textLabel.set_text(this._showTable ? _("Overview") : _("All SMART values"));
        const visible = this._showTable && rows.length > 0;
        this._table.get_parent().visible = visible;
        // The table takes the place of the overview, so that the menu does not get too tall
        this._overviewItem.actor.visible = !visible;
        const shown = visible ? JSON.stringify(rows) : "";
        if (shown === this._shownTable)
            return;
        this._shownTable = shown;
        this._table.destroy_all_children();
        if (!visible)
            return;
        rows.forEach(({ cells, style }, row) => {
            cells.forEach((text, column) => {
                const label = new St.Label({ text, style_class: "diskhealth-table" });
                if (style)
                    label.add_style_class_name(style);
                this._table.layout_manager.attach(label, column, row, 1, 1);
            });
        });
    }

    _copySummary() {
        const disk = this._disk;
        const lines = [disk.model, [disk.sizeText, disk.kindText].filter(x => x).join(" · "), ""];
        for (const problem of disk.health.problems)
            lines.push("! " + problem.text);
        if (disk.note)
            lines.push(disk.note);
        for (const [label, value] of this._rows())
            lines.push("%s: %s".format(label, value));
        const table = this._tableRows();
        if (table.length)
            lines.push("", ...table.map(row => row.cells.join("\t")));
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, lines.join("\n") + "\n");
    }
}

class DiskHealthApplet extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._signals = new SignalManager.SignalManager(null);
        this._cancellable = new Gio.Cancellable();
        this._removed = false;
        this._manager = null;
        this._disks = new Map();
        this._items = new Map();
        this._state = { disks: {} };
        this._rescanId = 0;
        this._evaluateId = 0;
        this._checkTimerId = 0;
        this._testTimerId = 0;
        this._scheduleId = 0;
        this._missingId = 0;
        this._checkingId = 0;
        this._scrollId = 0;
        this._missing = new Map();
        this._passedTests = [];
        // Whether smartctl may be used without the password, see README.md
        this._withoutPassword = false;
        this._canHavePermission = false;
        this._shutdownAfterTests = false;
        this._shutdownTimerId = 0;
        this._shutdownTime = 0;
        this._shutdownWarningTime = 0;
        this._preventsSuspend = false;
        this._awakeCookie = null;
        this._smartctl = null;
        this._installer = null;
        this._installing = false;
        this._session = null;
        this._power = null;
        this._lastCheckTime = 0;
        this.isCheckingAll = false;
        this._saving = false;
        this._saveAgain = false;

        this._bindSettings(metadata.uuid, instanceId);
        this._signals.connect(DESKTOP_SETTINGS, "changed::clock-use-24h", () => this._queueEvaluate());
        // The panel can be dark while the menus are light
        this._signals.connect(this.actor, "style-changed", () => adaptColors(this.actor, this.actor));

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._buildMenu();
        this._updatePanel();

        this._start();
    }

    _bindSettings(uuid, instanceId) {
        this.settings = new Settings.AppletSettings(this, uuid, instanceId);
        const evaluate = () => this._queueEvaluate();
        this.settings.bind("panel-label", "panelLabel", evaluate);
        this.settings.bind("interval", "interval", () => this._startCheckTimer());
        this.settings.bind("show-without-smart", "showWithoutSmart", () => this._queueRescan());
        this.settings.bind("show-serial", "showSerial", evaluate);
        this.settings.bind("report-location", "reportLocation");
        this.settings.bind("report-folder", "reportFolder");
        this.settings.bind("notify-problems", "notifyProblems");
        this.settings.bind("notify-tests", "notifyTests");
        this.settings.bind("life-limit", "lifeLimit", evaluate);
        this.settings.bind("temperature-unit", "temperatureUnit", () => this._updateTemperatureUnit());
        this.settings.bind("uses-fahrenheit", "usesFahrenheit");
        for (const [key, property] of TEMPERATURE_LIMITS) {
            this.settings.bind(key, property, () => this._syncLimit(property));
            this.settings.bind(key + "-f", property + "F", () => this._syncLimit(property));
        }
        this._updateTemperatureUnit();
        this.settings.bind("keep-awake", "keepAwake", evaluate);
        this.settings.bind("panel-test", "panelTest", evaluate);
        const schedule = () => {
            this._queueEvaluate();
            this._startSchedule(10);
        };
        this.settings.bind("auto-short", "autoShort", schedule);
        this.settings.bind("auto-short-days", "autoShortDays", evaluate);
        this.settings.bind("auto-long", "autoLong", schedule);
        this.settings.bind("auto-long-days", "autoLongDays", evaluate);
        this.settings.bind("auto-long-days-ssd", "autoLongDaysSsd", evaluate);
    }

    _updateTemperatureUnit() {
        Health.display.fahrenheit = this.temperatureUnit === "auto"
            ? Health.regionUsesFahrenheit() : this.temperatureUnit === "fahrenheit";
        if (this.usesFahrenheit !== Health.display.fahrenheit) {
            for (const [, property] of TEMPERATURE_LIMITS) {
                if (Health.display.fahrenheit)
                    this[property + "F"] = Math.round(Health.toFahrenheit(this[property]));
                else
                    this[property] = Math.round(Health.toCelsius(this[property + "F"]));
            }
            // The settings window shows the limits in this unit
            this.usesFahrenheit = Health.display.fahrenheit;
        }
        this._queueEvaluate();
    }

    // Each limit is stored in both units, because the settings window cannot convert them.
    // The one that the user sees counts, and the other one follows.
    _syncLimit(property) {
        if (Health.display.fahrenheit)
            this[property] = Math.round(Health.toCelsius(this[property + "F"]));
        else
            this[property + "F"] = Math.round(Health.toFahrenheit(this[property]));
        this._queueEvaluate();
    }

    _limit(property) {
        return Health.display.fahrenheit ? Health.toCelsius(this[property + "F"]) : this[property];
    }

    _buildMenu() {
        this._summaryIcon = new St.Icon({ icon_type: St.IconType.SYMBOLIC, icon_size: 32 });
        this._summaryTitle = new St.Label({ text: _("Searching for drives…"), style_class: "diskhealth-title" });
        this._summaryTitle.connect("style-changed", () => adaptColors(this.menu.actor, this._summaryTitle));
        this._summaryText = new St.Label({ style_class: "diskhealth-dim" });
        const texts = new St.BoxLayout({ vertical: true });
        texts.add_actor(this._summaryTitle);
        texts.add_actor(this._summaryText);
        const summary = new WideItem();
        summary.addActor(this._summaryIcon, { span: 0 });
        summary.addActor(texts, { span: -1, expand: true });
        this.menu.addMenuItem(summary);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // What the user can do right now, such as starting a test that is due
        this._actionSection = new PopupMenu.PopupMenuSection();
        this._shownActions = "";
        this.menu.addMenuItem(this._actionSection);

        this._shutdownSwitch = new WideSwitchItem(_("Shut down the computer when all self-tests are finished"), false);
        this._shutdownSwitch.connect("toggled", (item, state) => this._setShutdownAfterTests(state));
        this.menu.addMenuItem(this._shutdownSwitch);

        this._header = new InfoItem();
        for (const [text, style] of [[_("Drive"), ""], [_("Status"), " diskhealth-status"], [_("Life left"), " diskhealth-life"],
            [_("Temperature"), " diskhealth-temperature"]])
            this._header.addActor(new St.Label({ text, style_class: "diskhealth-dim" + style }));
        this.menu.addMenuItem(this._header);
        this._driveSection = new ScrolledSection();
        this.menu.addMenuItem(this._driveSection);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Checking keeps the menu open, because the status of each drive shows the progress
        this._checkButton = newButton("view-refresh-symbolic", _("Check all now"), () => this._checkAllVisibly());
        this._testAllButton = newButton("media-playback-start-symbolic", _("Short test of all"), () => {
            this.menu.close(false);
            this.startTest(this._testableDisks(), "short");
        });
        this._testAllLongButton = newButton("media-seek-forward-symbolic", _("Long test of all"), () => {
            this.menu.close(false);
            this.startTest(this._testableDisks(), "extended");
        });
        const buttons = [this._checkButton, this._testAllButton, this._testAllLongButton];
        const disksApp = Cinnamon.AppSystem.get_default().lookup_app("org.gnome.DiskUtility.desktop");
        if (disksApp) {
            buttons.push(newButton("drive-harddisk-symbolic", disksApp.get_name(), () => {
                this.menu.close(false);
                disksApp.activate();
            }));
        }
        buttons.push(newButton("preferences-system-symbolic", _("Settings"), () => {
            this.menu.close(false);
            this.configureApplet();
        }));
        this.menu.addMenuItem(newButtonRow(buttons));
    }

    async _start() {
        try {
            await this._loadState();
            await this._readPermission();
            await this._findSmartctl();
            await this._connectToUDisks();
        } catch (e) {
            if (this._removed)
                return;
            global.logError(UUID + ": " + e.message);
            this._summaryTitle.set_text(_("The system service UDisks2 is not available."));
            return;
        }
        if (this._removed)
            return;
        this._rescan();
        this._startCheckTimer();
        this._startSchedule(SCHEDULE_DELAY_SECONDS);
        this._connectToSession();
        this._watchPower();
        this._showMissedMessages();
        this._restoreShutdown();
    }

    async _restoreShutdown() {
        this._bootId = await readText("/proc/sys/kernel/random/boot_id");
        if (this._removed)
            return;
        const wanted = this._state.shutdownBoot === this._bootId && this._bootId !== "";
        delete this._state.shutdownBoot;
        if (wanted && this._hasRunningTests())
            this._setShutdownAfterTests(true);
        else
            this._saveState();
    }

    _permissionMarker() {
        return GLib.build_filenamev([this._stateFolder(), "without-password"]);
    }

    async _readPermission() {
        this._withoutPassword = await fileType(this._permissionMarker()) !== null;
        // Old versions of polkit do not have this folder
        const folder = await fileType(GLib.path_get_dirname(PERMISSION_FILE));
        this._canHavePermission = folder === Gio.FileType.DIRECTORY && /^[\w.-]+$/.test(GLib.get_user_name());
    }

    // The rules folder is not readable for users, so the applet remembers whether it has the permission
    _setPermission(allowed) {
        this._withoutPassword = allowed;
        if (allowed)
            this._writeFile(this._stateFolder(), "without-password", "1\n").catch(e => global.logWarning("%s: %s".format(UUID, e.message)));
        else
            Gio.File.new_for_path(this._permissionMarker()).delete_async(GLib.PRIORITY_DEFAULT, null, null);
        this._queueEvaluate();
    }

    // Called by the button in the settings
    onPermissionButton() {
        if (!this._canHavePermission) {
            this._notify(_("Not possible on this system"),
                _("Your system uses an old version of polkit. Self-tests keep asking for the password."), "caution");
            return;
        }
        if (this._withoutPassword) {
            new ModalDialog.ConfirmDialog(
                _("Self-tests and reading SMART values currently work without the password.\n\nDo you want to remove this permission?"),
                () => this._changePermission(false)).open();
            return;
        }
        new ModalDialog.ConfirmDialog(
            _("Allow self-tests and reading SMART values without the password?\n\nAll programs that you start can then run and stop self-tests and read\nthe SMART values of your drives. Nothing else is allowed, and no data\non the drives is changed.\n\nYour system asks for the administrator password once.\nThis applet never gets to see it."),
            () => this._changePermission(true)).open();
    }

    // Only programs of the system run as administrator here, never a file that the user could change
    _changePermission(allow) {
        const argv = allow
            ? ["pkexec", "/usr/bin/install", "-m", "644", "/dev/stdin", PERMISSION_FILE]
            : ["pkexec", "/usr/bin/rm", "-f", PERMISSION_FILE];
        const failed = message => {
            if (!this._removed)
                this._notify(_("The permission could not be changed"), message, "caution");
        };
        try {
            const input = allow ? Gio.SubprocessFlags.STDIN_PIPE : Gio.SubprocessFlags.NONE;
            const process = startProcess(argv, input | Gio.SubprocessFlags.STDERR_PIPE);
            process.communicate_utf8_async(allow ? permissionRule(GLib.get_user_name()) : null, this._cancellable, (source, result) => {
                try {
                    const [, , errors] = source.communicate_utf8_finish(result);
                    const status = source.get_exit_status();
                    if (status !== 0) {
                        // 126: the user closed the password dialog
                        if (status !== 126)
                            failed(errors);
                        return;
                    }
                } catch (e) {
                    failed(e.message);
                    return;
                }
                this._setPermission(allow);
                this._notify(allow ? _("The password is no longer needed") : _("The permission was removed"),
                    allow ? _("Self-tests and the check of USB drives now run by themselves.") : _("Self-tests ask for the password again."), "good");
                if (allow)
                    this._checkAll(true);
            });
        } catch (e) {
            failed(e.message);
        }
    }

    _connectToUDisks() {
        return new Promise((resolve, reject) => {
            Gio.DBusObjectManagerClient.new_for_bus(
                Gio.BusType.SYSTEM, Gio.DBusObjectManagerClientFlags.NONE,
                UDISKS, "/org/freedesktop/UDisks2", null, this._cancellable,
                (source, result) => {
                    try {
                        this._manager = Gio.DBusObjectManagerClient.new_for_bus_finish(result);
                    } catch (e) {
                        reject(e);
                        return;
                    }
                    for (const signal of ["object-added", "object-removed"]) {
                        this._signals.connect(this._manager, signal, (manager, object) => {
                            if (object.get_interfaces().some(proxy => USED_INTERFACES.includes(proxy.get_interface_name())))
                                this._queueRescan();
                        });
                    }
                    for (const signal of ["interface-added", "interface-removed"]) {
                        this._signals.connect(this._manager, signal, (manager, object, proxy) => {
                            if (USED_INTERFACES.includes(proxy.get_interface_name()))
                                this._queueRescan();
                        });
                    }
                    this._signals.connect(this._manager, "interface-proxy-properties-changed", (manager, object, proxy) => {
                        if (USED_INTERFACES.includes(proxy.get_interface_name()))
                            this._queueEvaluate();
                    });
                    resolve();
                });
        });
    }

    // Drives

    _queueRescan() {
        if (this._rescanId || !this._manager)
            return;
        this._rescanId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RESCAN_DELAY_MS, () => {
            this._rescanId = 0;
            this._rescan();
            return GLib.SOURCE_REMOVE;
        });
    }

    _rescan() {
        const found = new Map();
        for (const object of this._manager.get_objects()) {
            const drive = object.get_interface(IFACE_DRIVE);
            if (!drive || isOpticalDrive(drive))
                continue;
            const ata = object.get_interface(IFACE_ATA);
            const nvme = object.get_interface(IFACE_NVME);
            if (!nvme && !prop(ata, "SmartSupported", false) && (isPortableStorage(drive) || !this.showWithoutSmart))
                continue;
            const path = object.get_object_path();
            const disk = this._disks.get(path) || { path, attributes: null, asleep: false, failed: false, checking: false };
            Object.assign(disk, { drive, ata, nvme });
            found.set(path, disk);
        }

        for (const [path, item] of this._items) {
            if (!found.has(path)) {
                item.destroy();
                this._items.delete(path);
            }
        }
        this._watchMissing(found);
        const added = [...found.values()].filter(disk => !this._disks.has(disk.path));
        // Drives without SMART data go to the end of the list
        const rank = disk => disk.nvme || prop(disk.ata, "SmartSupported", false) ? 0 : 1;
        this._disks = new Map([...found].sort(([pathA, a], [pathB, b]) =>
            rank(a) - rank(b) || pathA.localeCompare(pathB)));
        this._evaluate();
        // Creating the lines of new drives takes a moment, which would be noticeable when opening the menu
        this._updateMenu();
        // New drives are running anyway, so a check does not wake them up
        for (const disk of this._disks.values())
            this._updateConnection(disk);
        for (const disk of added)
            this._check(disk, true);
    }

    async _updateConnection(disk) {
        const connection = disk.device ? await readConnection(disk.device) : "";
        if (connection !== disk.connection) {
            disk.connection = connection;
            this._queueEvaluate();
        }
    }

    // An internal drive that disappears while the computer is running has most likely failed
    _watchMissing(found) {
        // If UDisks2 itself was restarted, all drives are gone for a moment
        if (!this._manager.name_owner || found.size === 0)
            return;
        for (const [path, disk] of this._disks) {
            if (!found.has(path) && !disk.isExternal)
                this._missing.set(disk.key, disk.model);
        }
        if (!this._missing.size || this._missingId)
            return;
        this._missingId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, MISSING_DELAY_SECONDS, () => {
            this._missingId = 0;
            if (this._manager.name_owner) {
                const present = [...this._disks.values()].map(disk => disk.key);
                for (const [key, model] of this._missing) {
                    if (!present.includes(key) && this.notifyProblems)
                        this._report(_("Drive has disappeared: %s").format(model),
                            _("The computer can no longer reach this internal drive. If you did not remove it yourself, it may have failed or its cable is loose."), "bad");
                }
                this._missing.clear();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _blocks() {
        const blocks = [];
        for (const object of this._manager.get_objects()) {
            const block = object.get_interface(IFACE_BLOCK);
            if (block)
                blocks.push({ path: object.get_object_path(), block, object });
        }
        return blocks;
    }

    // Adds the device file and the mount points to the drives
    _mapBlocks() {
        const blocks = this._blocks();
        const byPath = new Map(blocks.map(x => [x.path, x]));
        for (const disk of this._disks.values()) {
            disk.device = "";
            disk.mounts = [];
            disk.places = [];
        }
        for (const entry of blocks) {
            // An unlocked encrypted volume points to the block device it is stored on
            let base = entry;
            let backing = prop(base.block, "CryptoBackingDevice", "/");
            while (backing !== "/" && byPath.has(backing)) {
                base = byPath.get(backing);
                backing = prop(base.block, "CryptoBackingDevice", "/");
            }
            const disk = this._disks.get(prop(base.block, "Drive", "/"));
            if (!disk)
                continue;
            if (base === entry && !entry.object.get_interface(IFACE_PARTITION))
                disk.device = bytesToPath(prop(entry.block, "Device", []));
            const filesystem = entry.object.get_interface(IFACE_FILESYSTEM);
            for (const bytes of prop(filesystem, "MountPoints", [])) {
                const path = bytesToPath(bytes);
                disk.mounts.push(path);
                // The name of a file system says more than an identifier or a long path
                const label = prop(entry.block, "IdLabel", "");
                disk.places.push(label && /^\/(mnt|media|run\/media)\//.test(path) ? label : shortenPath(path));
            }
        }
        for (const disk of this._disks.values())
            for (const name of ["mounts", "places"])
                disk[name] = [...new Set(disk[name])].sort();
    }

    // Collects everything that is shown about a drive from the cached D-Bus properties
    _describe(disk) {
        const { drive, ata, nvme } = disk;
        const rotation = prop(drive, "RotationRate", 0);
        const bus = prop(drive, "ConnectionBus", "");

        disk.type = nvme ? "nvme" : ata ? "ata" : null;
        disk.isExternal = bus === "usb" || prop(drive, "Removable", false) || prop(drive, "MediaRemovable", false);
        disk.kind = nvme || rotation === 0 ? "ssd" : "hdd";
        disk.model = [prop(drive, "Vendor", ""), prop(drive, "Model", "")].join(" ").replace(/\s+/g, " ").trim() || _("Unknown drive");
        disk.serial = prop(drive, "Serial", "");
        disk.firmware = prop(drive, "Revision", "");
        disk.key = prop(drive, "Id", "") || disk.path;
        const size = prop(drive, "Size", 0);
        disk.sizeText = size ? GLib.format_size(size) : "";
        if (nvme)
            disk.kindText = _("NVMe SSD");
        else if (rotation > 0)
            disk.kindText = _("Hard disk, %d rpm").format(rotation);
        else if (rotation === 0)
            disk.kindText = bus === "usb" ? _("USB SSD") : _("SSD");
        else
            disk.kindText = bus === "usb" ? _("USB drive") : _("Hard disk");

        disk.smart = null;
        disk.canEnable = false;
        disk.extraRows = [];
        disk.nvmeRows = [];
        disk.note = "";
        if (nvme)
            this._describeNvme(disk);
        else if (ata)
            this._describeAta(disk);
        else if (/nvme/i.test(disk.device))
            disk.note = _("Reading NVMe drives needs UDisks2 version 2.10 or newer. The full smartctl report still works.");
        else
            disk.note = _("This drive or its USB adapter does not provide SMART data.");
        if (disk.failed)
            disk.note = disk.loaded ? _("The last check failed. These are the last known values.")
                : _("The SMART data could not be read. With USB drives, the adapter is often the reason.");
        if (disk.asleep)
            disk.note = _("The drive is asleep. These are the last known values.");

        // Some USB adapters claim that the drive is asleep whenever UDisks2 asks without waking it up
        disk.needsSmartctl = !disk.canEnable && (!disk.smart || (!disk.smart.updated &&
            (disk.failed || (disk.isExternal && disk.asleep) || this.stateFor(disk).smartctl !== undefined)));
        if (disk.needsSmartctl)
            this._describeSmartctl(disk);
    }

    // Values that were read with smartctl because UDisks2 cannot read this drive
    _describeSmartctl(disk) {
        const data = this.stateFor(disk).smartctl;
        if (!data) {
            disk.smart = null;
            return;
        }
        disk.loaded = true;
        disk.type = data.type;
        disk.smart = data.smart;
        disk.attributes = data.attributes;
        disk.extraRows = [];
        disk.nvmeRows = [];
        if (data.type === "nvme")
            this._describeNvmeValues(disk);
        else
            this._describeAtaValues(disk);
        disk.note = !this.needsPassword(disk) ? "" : _("These values were read with smartctl. They are not updated automatically because that needs the password.");
    }

    _describeAta(disk) {
        const { ata } = disk;
        disk.attributes = disk.attributes || [];
        if (!prop(ata, "SmartSupported", false)) {
            disk.note = _("This drive does not support SMART.");
            return;
        }
        if (!prop(ata, "SmartEnabled", false)) {
            disk.note = _("SMART is turned off for this drive.");
            disk.canEnable = true;
            return;
        }
        disk.smart = {
            updated: prop(ata, "SmartUpdated", 0),
            failing: prop(ata, "SmartFailing", false),
            temperature: prop(ata, "SmartTemperature", 0),
            powerOnSeconds: prop(ata, "SmartPowerOnSeconds", 0),
            attributesFailing: prop(ata, "SmartNumAttributesFailing", 0),
            badSectors: prop(ata, "SmartNumBadSectors", 0),
            testStatus: prop(ata, "SmartSelftestStatus", ""),
            testRemaining: prop(ata, "SmartSelftestPercentRemaining", -1),
        };
        this._describeAtaValues(disk);
    }

    _describeAtaValues(disk) {
        for (const [id, label] of [[241, _("Data written")], [246, _("Data written")], [242, _("Data read")], [12, _("Switched on")]]) {
            const attribute = disk.attributes.find(a => a.id === id);
            if (!attribute || attribute.unit === Health.Unit.UNKNOWN || (id > 200 && attribute.unit !== Health.Unit.MB))
                continue;
            const value = id === 12 ? ngettext("%d time", "%d times", attribute.pretty).format(attribute.pretty) : Health.prettyValue(attribute);
            disk.extraRows.push([label, value]);
        }
    }

    _describeNvme(disk) {
        const { nvme } = disk;
        disk.attributes = disk.attributes || {};
        disk.smart = {
            updated: prop(nvme, "SmartUpdated", 0),
            criticalWarnings: prop(nvme, "SmartCriticalWarning", []),
            temperature: prop(nvme, "SmartTemperature", 0),
            powerOnHours: prop(nvme, "SmartPowerOnHours", 0),
            testStatus: prop(nvme, "SmartSelftestStatus", ""),
            testRemaining: prop(nvme, "SmartSelftestPercentRemaining", -1),
        };
        this._describeNvmeValues(disk);
    }

    _describeNvmeValues(disk) {
        const a = disk.attributes;
        if (a.total_data_written === undefined)
            return;
        const num = Health.num;
        const percent = value => _("%s%%").format(num(value));
        const kelvin = value => value > 0 ? Health.temperatureText(value - 273.15) : "–";
        disk.extraRows = [
            [_("Data written"), GLib.format_size(a.total_data_written)],
            [_("Data read"), GLib.format_size(a.total_data_read)],
            [_("Switched on"), ngettext("%d time", "%d times", a.power_cycles).format(a.power_cycles)],
        ];
        disk.nvmeRows = [
            [_("Available reserve"), percent(a.avail_spare)],
            [_("Reserve limit"), percent(a.spare_thresh)],
            [_("Life used"), percent(a.percent_used)],
            [_("Uncorrectable errors"), num(a.media_errors)],
            [_("Error log entries"), num(a.num_err_log_entries)],
            [_("Unexpected power losses"), num(a.unsafe_shutdowns)],
            [_("Busy time"), ngettext("%d minute", "%d minutes", a.ctrl_busy_time).format(a.ctrl_busy_time)],
            [_("Warning temperature"), kelvin(a.wctemp)],
            [_("Critical temperature"), kelvin(a.cctemp)],
            [_("Time above warning temperature"), ngettext("%d minute", "%d minutes", a.warning_temp_time).format(a.warning_temp_time)],
            [_("Time above critical temperature"), ngettext("%d minute", "%d minutes", a.critical_temp_time).format(a.critical_temp_time)],
        ];
        (a.temp_sensors || []).forEach((value, index) => {
            if (value > 0)
                disk.nvmeRows.push([_("Temperature sensor %d").format(index + 1), kelvin(value)]);
        });
    }

    // Reading SMART data

    _startCheckTimer() {
        this._stopTimer("_checkTimerId");
        this._checkTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this.interval * 60, () => {
            this._checkAll(false);
            this._runSchedule();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopTimer(name) {
        if (this[name]) {
            GLib.source_remove(this[name]);
            this[name] = 0;
        }
    }

    _checkAll(wakeUp) {
        return Promise.all([...this._disks.values()].map(disk => this._check(disk, wakeUp)));
    }

    // Fast drives show it as long as the timer runs, slow ones until they have answered
    showsChecking(disk) {
        return this.isCheckingAll && (this._checkingId > 0 || disk.checking);
    }

    async _checkAllVisibly() {
        if (this.isCheckingAll)
            return;
        this.isCheckingAll = true;
        const shownLongEnough = new Promise(resolve => {
            this._checkingId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MIN_CHECKING_MS, () => {
                this._checkingId = 0;
                this._queueEvaluate();
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
        for (const item of this._items.values())
            item.updateStatus();
        this._updateSummary();
        await Promise.all([this._checkAll(true), shownLongEnough]);
        this.isCheckingAll = false;
        if (this._removed)
            return;
        this._stopTimer("_evaluateId");
        this._evaluate();
    }

    // Makes UDisks2 read the SMART data of a drive. This needs no password for the active user.
    async _check(disk, wakeUp) {
        if (disk.checking)
            return;
        disk.checking = true;
        // Even a drive that always seems to be asleep is checked once a day
        const wake = wakeUp || (disk.smart && disk.smart.updated > 0 && now() - disk.smart.updated > DAY_SECONDS);
        const onlySmartctl = disk.needsSmartctl && this._withoutPassword && this.stateFor(disk).smartctl !== undefined;
        const answered = !onlySmartctl && await this._checkWithUDisks(disk, wake);
        if (!answered && this._withoutPassword && disk.isExternal && disk.device && !disk.canEnable && !this._removed)
            await this._checkWithSmartctl(disk, wake);
        disk.checking = false;
        this._queueEvaluate();
    }

    async _checkWithUDisks(disk, wakeUp) {
        const proxy = disk.nvme || disk.ata;
        if (!proxy)
            return false;
        if (disk.ata && !(prop(disk.ata, "SmartSupported", false) && prop(disk.ata, "SmartEnabled", false)))
            return false;

        const options = { "auth.no_user_interaction": new GLib.Variant("b", true) };
        if (!disk.nvme && !wakeUp)
            options.nowakeup = new GLib.Variant("b", true);
        const parameters = () => new GLib.Variant("(a{sv})", [options]);

        try {
            await call(proxy, "SmartUpdate", parameters());
            const reply = await call(proxy, "SmartGetAttributes", parameters());
            disk.attributes = disk.nvme ? reply.recursiveUnpack()[0] :
                Health.fixAttributes(this._ataAttributes(reply.deepUnpack()[0]), disk.kind, disk.model);
            disk.asleep = false;
            disk.failed = false;
            disk.failures = 0;
            disk.loaded = true;
            this._lastCheckTime = now();
            return true;
        } catch (e) {
            disk.asleep = /WouldWakeup/.test(remoteError(e));
            disk.failed = !disk.asleep;
            if (disk.failed)
                this._countFailure(disk);
            if (disk.failures === 1 && disk.failed && !this._removed)
                global.logWarning("%s: %s: %s".format(UUID, disk.path, e.message));
        }
        return false;
    }

    _checkWithSmartctl(disk, wakeUp) {
        return new Promise(resolve => {
            const options = wakeUp ? ["--json", "-x"] : ["--json", "-n", "standby", "-x"];
            const failed = status => {
                // pkexec exits with these codes if the permission is missing. Without it, the password
                // dialog would come back with every check.
                if (status === 126 || status === 127)
                    this._setPermission(false);
                resolve();
            };
            this._runSmartctl(disk, options, output => {
                if (this._storeSmartctl(disk, output) === "retry")
                    this._runSmartctl(disk, options, again => resolve(this._storeSmartctl(disk, again)), failed);
                else
                    resolve();
            }, failed);
        });
    }

    // An internal drive that used to answer and then stops doing so is in trouble
    _countFailure(disk) {
        disk.failures = (disk.failures || 0) + 1;
        if (disk.failures === FAILURES_BEFORE_WARNING && disk.loaded && !disk.isExternal && this.notifyProblems && !this._removed)
            this._report(_("Drive does not answer: %s").format(disk.model),
                _("Its health could not be read several times in a row. Back up your data and check the cable."), "bad");
    }

    _ataAttributes(list) {
        return list.map(([id, name, flags, value, worst, threshold, pretty, unit]) =>
            ({ id, name, prefail: (flags & 1) !== 0, value, worst, threshold, pretty, unit }));
    }

    // Judging and showing

    _queueEvaluate() {
        if (this._evaluateId || !this._manager)
            return;
        this._evaluateId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, EVALUATE_DELAY_MS, () => {
            this._evaluateId = 0;
            // As long as "Checking…" is shown for all drives, the timer of it does this at the end
            if (!this._checkingId)
                this._evaluate();
            return GLib.SOURCE_REMOVE;
        });
    }

    _evaluate() {
        this._mapBlocks();
        const limits = { hdd: this._limit("tempHdd"), ssd: this._limit("tempSsd"), nvme: this._limit("tempNvme"), life: this.lifeLimit };
        const before = JSON.stringify(this._state);
        let testing = false;

        for (const disk of this._disks.values()) {
            this._describe(disk);
            const state = this.stateFor(disk);
            disk.health = Health.assess(disk, limits, {
                wasHot: "temperature" in state.seen,
                acknowledged: state.acknowledged,
            });
            if (disk.health.test) {
                this._protectFromHeat(disk, state);
                this._followTest(disk, state);
                this._warn(disk, state);
                testing = testing || state.test !== undefined;
            }
        }

        this._reportPassedTests();
        this._updateTestTimer(testing);
        if (JSON.stringify(this._state) !== before)
            this._saveState();
        // While the menu is closed, nobody sees it. It is updated when it opens.
        if (this.menu.isOpen)
            this._updateMenu();
        this._updatePanel();
        this._updatePower();
    }

    _updateMenu() {
        for (const [path, disk] of this._disks) {
            let item = this._items.get(path);
            if (!item) {
                item = new DriveMenuItem(this, disk);
                item.menu.connect("open-state-changed", (menu, open) => this._onDriveOpened(path, open));
                item.connect("active-changed", () => {
                    // With the mouse, the list must not move by itself
                    if (item.active && !item.actor.hover)
                        this._driveSection.scrollTo(item);
                });
                this._items.set(path, item);
                this._driveSection.addMenuItem(item);
            }
            item.update(disk);
        }
        this._updateSummary();
        this._updateActions();
        this._header.actor.visible = this._disks.size > 0;
        // They stay in their place while all drives are being tested
        const canTest = this._testableDisks().length > 0;
        for (const button of [this._testAllButton, this._testAllLongButton]) {
            if (!canTest && global.stage.key_focus === button)
                this._checkButton.grab_key_focus();
            button.reactive = button.can_focus = canTest;
            button.opacity = canTest ? 255 : 100;
        }
        const canShutDown = this._shutdownAfterTests || this._hasRunningTests();
        if (!canShutDown && global.stage.key_focus === this._shutdownSwitch.actor)
            this._checkButton.grab_key_focus();
        this._shutdownSwitch.actor.visible = canShutDown;
        this._shutdownSwitch.setToggleState(this._shutdownAfterTests);
    }

    _updateSummary() {
        const disks = [...this._disks.values()];
        const count = status => disks.filter(disk => disk.health.status === status).length;
        const bad = count("bad"), caution = count("caution"), unknown = count("unknown"), good = count("good");
        const testing = disks.map(disk => this.testProgress(disk)).filter(x => x && !x.finished).length;

        let title, status;
        if (!disks.length)
            title = this._manager.name_owner ? _("No drives found.") : _("The system service UDisks2 is not available.");
        else if (bad)
            title = ngettext("%d drive is failing. Back up your data now.", "%d drives are failing. Back up your data now.", bad).format(bad);
        else if (caution)
            title = ngettext("%d drive needs your attention.", "%d drives need your attention.", caution).format(caution);
        else if (good)
            title = unknown ? ngettext("%d drive is fine.", "%d drives are fine.", good).format(good) : _("All drives are fine.");
        else
            title = _("No drive provides health data.");
        status = bad ? "bad" : caution ? "caution" : good ? "good" : "unknown";

        const details = disks.filter(disk => ["bad", "caution"].includes(disk.health.status)).map(disk => disk.model);
        if (this.isCheckingAll)
            details.push(_("Checking…"));
        else if (this._lastCheckTime)
            details.push(_("Last checked at %s").format(timeText(this._lastCheckTime)));
        if (testing)
            details.push(ngettext("%d self-test is running", "%d self-tests are running", testing).format(testing));
        if (this._shutdownTime)
            details.push(_("Shutdown at %s").format(timeText(this._shutdownTime)));
        if (unknown && good + caution + bad)
            details.push(ngettext("%d drive without data", "%d drives without data", unknown).format(unknown));

        this._summaryTitle.set_text(title);
        this._summaryText.set_text(details.join(" · "));
        this._summaryIcon.set_icon_name(status === "good" ? "diskhealth-ok-symbolic" : this.iconNameFor(status));
        this._summaryIcon.style_class = "diskhealth-" + status;
    }

    _updateActions() {
        const actions = [];
        for (const disk of this._disks.values()) {
            const progress = this.testProgress(disk);
            if (progress && progress.finished)
                actions.push([_("The self-test of %s should be finished.").format(disk.model), _("Show result (password)"),
                    () => this.readWithSmartctl(disk)]);
        }
        const short = this._dueDisks("short");
        if (short.length)
            actions.push([ngettext("Short self-test is due for %d drive", "Short self-test is due for %d drives", short.length).format(short.length),
                _("Start now"), () => this.startTest(this._dueDisks("short"), "short")]);
        // Long tests run one after the other, so that the computer stays fast
        const long = this._dueDisks("extended");
        if (long.length && !this._isLongTestRunning())
            actions.push([ngettext("Long self-test is due for %d drive", "Long self-test is due for %d drives", long.length).format(long.length),
                _("Start with %s").format(long[0].model), () => this.startTest(this._dueDisks("extended").slice(0, 1), "extended")]);

        // Only these drives are worth it: USB drives behind some adapters, and NVMe drives with an old UDisks2
        const needsSmartctl = [...this._disks.values()].some(disk =>
            disk.needsSmartctl && (disk.isExternal || /nvme/i.test(disk.device)));
        const offersInstallation = needsSmartctl && !this._smartctl && this._installer;
        if (offersInstallation && !this._installing && !this._state.hideInstallation)
            actions.push([_("Some drives can only be read with “smartmontools”."), _("Install"),
                () => this._installSmartctl(), _("Do not show again"), () => {
                    this._state.hideInstallation = true;
                    this._saveState();
                    this._evaluate();
                }]);

        const asksForPassword = this.autoShort || this.autoLong || [...this._disks.values()].some(disk => this.needsPassword(disk));
        if (asksForPassword && !offersInstallation && !this._withoutPassword && !this._state.hidePermission && this._canHavePermission)
            actions.push([_("Self-tests and some USB drives need the password each time."), _("Change this…"),
                () => this.onPermissionButton(), _("Do not show again"), () => {
                    this._state.hidePermission = true;
                    this._saveState();
                    this._evaluate();
                }]);

        // Rebuilding the buttons would take the focus away, so this is only done if something has changed
        const shown = JSON.stringify(actions);
        if (shown === this._shownActions)
            return;
        this._shownActions = shown;
        if (global.stage.key_focus && this._actionSection.actor.contains(global.stage.key_focus))
            this._checkButton.grab_key_focus();
        this._actionSection.removeAll();
        this._actionSection.actor.visible = actions.length > 0;
        for (const [text, buttonText, callback, otherText, otherCallback] of actions) {
            const item = new WideItem();
            const row = new St.BoxLayout({ style_class: "diskhealth-buttons" });
            row.add_actor(new St.Icon({ icon_name: "appointment-soon-symbolic", icon_type: St.IconType.SYMBOLIC, icon_size: 16,
                style_class: "diskhealth-active", y_align: Clutter.ActorAlign.CENTER }));
            row.add_actor(new St.Label({ text, style_class: "diskhealth-active", y_align: Clutter.ActorAlign.CENTER }));
            row.add_actor(newButton("media-playback-start-symbolic", buttonText, () => {
                this.menu.close(false);
                callback();
            }));
            if (otherText) {
                row.add_actor(newButton("window-close-symbolic", otherText, () => {
                    // This button disappears. If it still had the focus, the whole menu would close.
                    this._checkButton.grab_key_focus();
                    otherCallback();
                }));
            }
            item.addActor(row, { span: -1, expand: true });
            this._actionSection.addMenuItem(item);
        }
        if (actions.length)
            this._actionSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    // What is known about a running test: { percent, text }, or null if none is running
    testProgress(disk) {
        const state = this.stateFor(disk);
        const running = disk.health && disk.health.test && disk.health.test.level === "running";
        if (!running && !state.test)
            return null;
        const test = state.test || {};
        const name = test.type === "extended" ? _("Long self-test") : test.type === "short" ? _("Short self-test") : _("Self-test");
        const elapsed = now() - (test.started || now());

        // Without the password, the progress can only be estimated
        if (this.needsPassword(disk)) {
            const duration = (test.minutes || (test.type === "extended" ? 0 : DEFAULT_SHORT_TEST_MINUTES)) * 60;
            if (duration && elapsed < duration) {
                return {
                    percent: Math.round(elapsed / duration * 100),
                    left: duration - elapsed,
                    text: _("%s is running, about %s left").format(name, durationText(duration - elapsed)),
                };
            }
            return { percent: null, finished: true, text: _("%s: read the values to see the result").format(name) };
        }

        const percent = running ? Health.testPercent(test, disk.health.test.percentDone) : 0;
        if (percent === null)
            return { percent, text: _("%s is running").format(name) };
        const left = this._secondsLeft(disk, test);
        if (left === null)
            return { percent, text: _("%s is running: %d%%").format(name, percent) };
        if (left < 5400)
            return { percent, left, text: _("%s is running: %d%%, about %s left").format(name, percent, durationText(left)) };
        return { percent, left, text: _("%s is running: %d%%, about %s left (until about %s)")
            .format(name, percent, durationText(left), timeText(now() + left)) };
    }

    _secondsLeft(disk, test) {
        if (!test.started)
            return null;
        // Once the drive has reported a step, its own speed says more than its size
        if (Health.hasSpeed(test))
            return Health.secondsLeft(test, now(), {
                slowsDown: disk.kind === "hdd" && test.type !== "short",
                lastDuration: (this.stateFor(disk).durations || {})[test.type],
            });
        if (!test.type)
            return null;
        const duration = test.minutes ? test.minutes * 60 : this.testDuration(disk, test.type);
        const left = duration - (now() - test.started);
        return left > 0 ? left : null;
    }

    // How long a test takes: as long as the last time, or else what the size of the drive suggests
    testDuration(disk, type) {
        const known = (this.stateFor(disk).durations || {})[type];
        if (known)
            return known;
        if (type === "short")
            return 120;
        const rotation = prop(disk.drive, "RotationRate", 0);
        const size = prop(disk.drive, "Size", 0);
        // Average reading speed in MB/s over the whole drive
        const speed = disk.kind === "ssd" ? 300 : size < 1000000000000 ? 75 : rotation >= 7200 ? 180 : 110;
        return size / (speed * 1000000);
    }

    // Only one drive is open at a time, so that the menu fits on the screen
    _onDriveOpened(openedPath, open) {
        if (!open)
            return;
        for (const [path, item] of this._items) {
            if (path !== openedPath)
                item.menu.close(false);
        }
        // The list scrolls as a whole. A second scroll area inside it would have no height.
        this._items.get(openedPath).menu.actor.vscrollbar_policy = St.PolicyType.NEVER;
        this.scrollToDrive(openedPath);
    }

    scrollToDrive(path) {
        // The details get their size when they are drawn for the first time
        this._stopTimer("_scrollId");
        this._scrollId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._scrollId = 0;
            if (this._items.has(path))
                this._driveSection.scrollTo(this._items.get(path));
            return GLib.SOURCE_REMOVE;
        });
    }

    iconNameFor(status, kind = "hdd") {
        const base = kind === "ssd" ? "diskhealth-ssd" : "diskhealth";
        return status === "caution" || status === "bad" ? "%s-%s-symbolic".format(base, status) : base + "-symbolic";
    }

    _updatePanel() {
        const disks = [...this._disks.values()].filter(disk => disk.health);
        const status = ["bad", "caution"].find(x => disks.some(disk => disk.health.status === x)) || "good";
        this.set_applet_icon_symbolic_name(this.iconNameFor(status));
        for (const name of ["caution", "bad"]) {
            if (name === status)
                this._applet_icon.add_style_class_name("diskhealth-" + name);
            else
                this._applet_icon.remove_style_class_name("diskhealth-" + name);
        }

        const temperatures = disks.map(disk => disk.health.temp).filter(temp => temp !== null);
        const vertical = this._orientation === St.Side.LEFT || this._orientation === St.Side.RIGHT;
        const tests = disks.map(disk => this.testProgress(disk)).filter(x => x && !x.finished);
        const percents = tests.map(x => x.percent).filter(x => x !== null);
        const label = [];
        if (this.panelTest && tests.length)
            label.push(percents.length ? _("Test %d%%").format(Math.min(...percents)) : _("Test running"));
        if (this.panelLabel === "temperature" && temperatures.length)
            label.push(Health.temperatureText(Math.max(...temperatures)));
        const showLabel = label.length > 0 && !vertical;
        this.set_applet_label(showLabel ? label.join(" · ") : "");
        this.hide_applet_label(!showLabel);

        const lines = disks.map(disk => {
            const parts = [Health.statusText(disk.health.status)];
            if (disk.health.temp !== null)
                parts.push(Health.temperatureText(disk.health.temp));
            const progress = this.testProgress(disk);
            const note = progress ? progress.text : this.dueText(disk);
            if (note)
                parts.push(note);
            return "%s: %s".format(disk.model, parts.join(", "));
        });
        this.set_applet_tooltip(lines.length ? lines.join("\n") : _("Disk Health"));
    }

    // Warnings

    stateFor(disk) {
        if (!this._state.disks[disk.key])
            this._state.disks[disk.key] = { seen: {}, acknowledged: {}, since: now() };
        return this._state.disks[disk.key];
    }

    _warn(disk, state) {
        const problems = disk.health.problems;
        const isNew = problem => !problem.acknowledged && !(state.seen[problem.key] >= problem.value);

        // Until the detailed values have been read, only the drive's own alarm counts. Comparing with the
        // stored values now would forget what the user already knows.
        if (!disk.loaded) {
            const alarms = problems.filter(problem => problem.level === "bad" && isNew(problem));
            for (const problem of alarms)
                state.seen[problem.key] = problem.value;
            this._reportProblems(disk, alarms);
            return;
        }

        let report = problems.filter(isNew);
        // Nobody should forget about a warning that is still open
        const open = problems.filter(problem => !problem.acknowledged && problem.key !== "temperature");
        if (!report.length && open.length && now() - (state.warned || 0) > WEEK_SECONDS)
            report = open;
        if (report.length)
            state.warned = now();

        state.seen = {};
        for (const problem of problems)
            state.seen[problem.key] = problem.value;
        // A warning that went away and comes back is new
        for (const key of Object.keys(state.acknowledged)) {
            if (!(key in state.seen))
                delete state.acknowledged[key];
        }
        this._reportProblems(disk, report);
        this._watchCable(disk, state);
    }

    _reportProblems(disk, problems) {
        if (!this.notifyProblems || !problems.length)
            return;
        const bad = problems.some(x => x.level === "bad");
        const title = bad ? _("Drive is failing: %s") : _("Drive warning: %s");
        const body = problems.map(x => x.text).concat(Health.adviceFor(problems)).join("\n");
        // Serious problems cannot be switched off. The others come back if they get worse.
        const actions = !bad && this.acknowledgeable(disk).length
            ? [[_("Only tell me if it gets worse"), () => this.acknowledge(disk)]] : [];
        this._report(title.format(disk.model), body, bad ? "bad" : "caution", actions);
    }

    _watchCable(disk, state) {
        const count = disk.health.cableErrors;
        const before = state.cableErrors;
        state.cableErrors = count;
        if (before === undefined || count <= before || count < (state.cableLimit || 0) || !this.notifyProblems)
            return;
        this._report(_("Drive warning: %s").format(disk.model),
            _("%d new transfer errors occurred (%d in total). The cable or its connector is often the cause.").format(count - before, count),
            "caution", [[_("Only tell me if it gets worse"), () => {
                state.cableLimit = count + CABLE_ERRORS_BEFORE_NEXT_WARNING;
                this._saveState();
            }]]);
    }

    acknowledgeable(disk) {
        return disk.health.problems.filter(x => x.level === "caution" && x.key !== "temperature" && !x.acknowledged);
    }

    acknowledge(disk) {
        const state = this.stateFor(disk);
        for (const problem of this.acknowledgeable(disk))
            state.acknowledged[problem.key] = problem.value;
        this._saveState();
        this._evaluate();
    }

    // Before the computer shuts down by itself, nobody is there to read the messages.
    // They are kept and shown again after the next login.
    _report(title, body, status, actions = []) {
        if (this._shutdownAfterTests) {
            this._state.messages = (this._state.messages || []).concat({ title, body, status }).slice(-20);
            this._saveState();
        }
        this._notify(title, body, status, actions);
    }

    _showMissedMessages() {
        const messages = this._state.messages || [];
        if (!messages.length)
            return;
        delete this._state.messages;
        this._saveState();
        const status = ["bad", "caution"].find(x => messages.some(message => message.status === x)) || "good";
        this._notify(_("Results of the last self-tests"),
            messages.map(message => message.title + "\n" + message.body).join("\n\n"), status);
    }

    // @actions is a list of [label, callback] for the buttons of the notification
    _notify(title, body, status, actions = []) {
        const icon = new St.Icon({
            icon_name: status === "shutdown" ? "system-shutdown" : status === "bad" ? "dialog-error" : status === "caution" ? "dialog-warning" : "drive-harddisk",
            icon_type: St.IconType.FULLCOLOR,
            icon_size: 36,
        });
        const source = new MessageTray.SystemNotificationSource();
        Main.messageTray.add(source);
        const notification = new MessageTray.Notification(source, title, body, { icon });
        notification.setTransient(false);
        notification.setUrgency(status === "bad" || status === "shutdown" ? MessageTray.Urgency.CRITICAL
            : status === "caution" ? MessageTray.Urgency.HIGH : MessageTray.Urgency.NORMAL);
        actions.forEach(([label], index) => notification.addButton(String(index), label));
        notification.connect("action-invoked", (self, id) => {
            if (!this._removed)
                actions[Number(id)][1]();
        });
        source.notify(notification);
    }

    // Self-tests

    // Drives that only smartctl can read, if smartctl needs the password
    needsPassword(disk) {
        return disk.needsSmartctl && !this._withoutPassword;
    }

    _hasRunningTests() {
        return [...this._disks.values()].some(disk => {
            const progress = this.testProgress(disk);
            return progress !== null && !progress.finished;
        });
    }

    _testableDisks() {
        return [...this._disks.values()].filter(disk =>
            disk.health && disk.health.test && !this.testProgress(disk) && !this.needsPassword(disk));
    }

    // One after the other, so that the password is not requested for several drives at once.
    // Automatic tests never open the password dialog. They return the drives that would need it.
    async startTest(disks, type, automatic = false) {
        const started = [];
        const options = automatic ? { "auth.no_user_interaction": new GLib.Variant("b", true) } : {};
        for (const [index, disk] of disks.entries()) {
            if (disk.needsSmartctl) {
                const start = this._testWithSmartctl(disk, type);
                if (this._withoutPassword)
                    await start;
                const ownState = this.stateFor(disk);
                ownState.attempts = Object.assign({}, ownState.attempts, { [type]: now() });
                continue;
            }
            try {
                await call(disk.nvme || disk.ata, "SmartSelftestStart", new GLib.Variant("(sa{sv})", [type, options]),
                    automatic ? Gio.DBusCallFlags.NONE : Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, NO_TIMEOUT);
            } catch (e) {
                if (this._removed)
                    return [];
                if (isCancelledByUser(e)) {
                    this._announceTests(started, type, automatic);
                    return disks.slice(index);
                }
                this._notify(_("The self-test could not be started: %s").format(disk.model), errorText(e), "caution");
                continue;
            }
            const state = this.stateFor(disk);
            state.test = { type, started: now(), running: false, automatic };
            state.attempts = Object.assign({}, state.attempts, { [type]: now() });
            started.push(disk.model);
            this._check(disk, true);
        }
        this._announceTests(started, type, automatic);
        return [];
    }

    _announceTests(models, type, automatic) {
        if (this._removed || !models.length)
            return;
        this._saveState();
        this._evaluate();
        if (!this.notifyTests)
            return;
        const title = type === "extended"
            ? automatic ? _("Automatic long self-test started") : _("Long self-test started")
            : automatic ? _("Automatic short self-test started") : _("Short self-test started");
        this._notify(title, models.join("\n") + "\n" +
            _("You can keep working. You will be notified when it is finished."), "good",
            type === "extended" && !automatic && !this._shutdownAfterTests
                ? [[_("Shut down when finished"), () => this._setShutdownAfterTests(true)]] : []);
    }

    async stopTest(disk) {
        if (disk.needsSmartctl) {
            this._runSmartctl(disk, ["-X"], () => this._testWasStopped(disk));
            return;
        }
        try {
            await call(disk.nvme || disk.ata, "SmartSelftestAbort", new GLib.Variant("(a{sv})", [{}]),
                Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, NO_TIMEOUT);
            this._testWasStopped(disk);
            this._check(disk, true);
        } catch (e) {
            if (!this._removed && !isCancelledByUser(e))
                this._notify(_("The self-test could not be stopped: %s").format(disk.model), errorText(e), "caution");
        }
    }

    _testWasStopped(disk) {
        const state = this.stateFor(disk);
        if (state.test)
            state.test.stoppedByUser = true;
        if (disk.needsSmartctl && state.smartctl) {
            state.smartctl.smart.testStatus = "aborted";
            state.smartctl.smart.updated = now();
            this._saveState();
            this._evaluate();
        }
    }

    // Without the password, the progress of such a test cannot be followed
    _testWithSmartctl(disk, type) {
        return new Promise(resolve => this._runSmartctl(disk, ["-t", type === "extended" ? "long" : "short"], output => {
            resolve();
            const match = output.match(/Please wait (\d+) minutes/);
            if (!/Testing has begun|Self-test has begun/i.test(output)) {
                this._notify(_("The self-test could not be started: %s").format(disk.model), output.trim().split("\n").pop(), "caution");
                return;
            }
            this.stateFor(disk).test = { type, started: now(), running: false, minutes: match ? Number(match[1]) : 0 };
            this._saveState();
            this._evaluate();
            const title = type === "extended" ? _("Long self-test started") : _("Short self-test started");
            if (!this.needsPassword(disk)) {
                this._notify(title, disk.model + "\n" + _("You can keep working. You will be notified when it is finished."), "good");
                return;
            }
            const text = match
                ? _("It takes about %d minutes. Then read the values again to see the result.").format(Number(match[1]))
                : _("Read the values again later to see the result.");
            this._notify(title, disk.model + "\n" + text, "good");
        }, this._withoutPassword ? resolve : null));
    }

    // A long test keeps a drive busy for hours. If that makes it too hot, its health is more important.
    _protectFromHeat(disk, state) {
        if (!state.test || state.test.tooHot || !this._withoutPassword || disk.health.test.level !== "running" ||
            !disk.health.problems.some(problem => problem.key === "temperature"))
            return;
        state.test.tooHot = true;
        this._report(_("Self-test stopped: %s").format(disk.model),
            _("The drive got too hot during the self-test. The test was stopped to protect it. Check the cooling."), "caution");
        this.stopTest(disk);
    }

    // Notices when a test has finished, no matter who started it
    _followTest(disk, state) {
        const test = disk.health.test;
        if (test.level === "running") {
            if (!state.test)
                state.test = { type: "", started: now() };
            state.test.running = true;
            if (test.percentDone !== null)
                Health.followPercent(state.test, test.percentDone, now(), this.testDuration(disk, state.test.type));
            return;
        }
        if (disk.needsSmartctl && state.test && disk.smart.updated <= state.test.started)
            return;
        if (!state.test || (!state.test.running && now() - state.test.started < TEST_START_GRACE_SECONDS))
            return;

        const { stoppedByUser, type } = state.test;
        // Only tests that were seen from the start to the end tell how long they take
        if (test.level === "good" && type && state.test.running && state.test.latest && now() - state.test.latest.time < DAY_SECONDS)
            state.durations = Object.assign({}, state.durations, { [type]: now() - state.test.started });
        if (test.level === "good" || test.level === "bad")
            state.results = Object.assign({}, state.results, { [type || "unknown"]: { status: test.status, time: now() } });
        delete state.test;
        // The failed test is reported right here, not once more as a new problem
        if (test.level === "bad")
            state.seen.selftest = 1;
        if (!this.notifyTests && !(test.level === "bad" && this.notifyProblems))
            return;
        if (test.level === "bad")
            this._report(_("Self-test failed: %s").format(disk.model),
                test.text + "\n" + Health.adviceFor(disk.health.problems), "bad");
        else if (test.level === "good")
            this._passedTests.push(disk.model);
        else if (!stoppedByUser)
            this._report(_("Self-test not finished: %s").format(disk.model), type === "extended"
                ? _("The long test has to run through in one go. It stops when the computer is switched off or restarted.")
                : test.text, "caution");
    }

    _updateTestTimer(testing) {
        if (!testing) {
            this._stopTimer("_testTimerId");
        } else if (!this._testTimerId) {
            this._testTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TEST_POLL_SECONDS, () => {
                for (const disk of this._disks.values()) {
                    const test = this.stateFor(disk).test;
                    if (!test)
                        continue;
                    if (this.needsPassword(disk))
                        this._followEstimatedTest(disk, test);
                    else if (!disk.needsSmartctl || now() - disk.smart.updated >= SMARTCTL_POLL_SECONDS)
                        this._check(disk, true);
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    // Waits for the short tests of the other drives, so that there is one message for all of them
    _reportPassedTests() {
        const shortRunning = [...this._disks.values()].some(disk => {
            const test = this.stateFor(disk).test;
            return test && test.type === "short" && !this.needsPassword(disk);
        });
        if (!this._passedTests.length || shortRunning)
            return;
        this._report(_("Self-test passed"), this._passedTests.join("\n") + "\n" + _("No errors were found."), "good");
        this._passedTests = [];
    }

    _followEstimatedTest(disk, test) {
        this._queueEvaluate();
        const progress = this.testProgress(disk);
        if (test.reminded || !progress || !progress.finished)
            return;
        test.reminded = true;
        this._saveState();
        if (this.notifyTests)
            this._notify(_("Self-test should be finished: %s").format(disk.model), _("Read the values to see the result."), "good",
                [[_("Read values (password)"), () => this.readWithSmartctl(disk)]]);
    }

    // Power: a test only survives if the computer stays on

    _watchPower() {
        UPowerGlib.Client.new_async(this._cancellable, (source, result) => {
            try {
                this._power = UPowerGlib.Client.new_finish(result);
            } catch (e) {
                // Computers without UPower have no battery
            }
        });
    }

    _connectToSession() {
        GnomeSession.SessionManager((proxy, error) => {
            if (error) {
                if (!this._removed)
                    global.logWarning("%s: %s".format(UUID, error.message));
                return;
            }
            this._session = proxy;
            this._updatePower();
        }, this._cancellable);
    }

    _updatePower() {
        const running = this._hasRunningTests();
        if (this._shutdownAfterTests)
            this._planShutdown(running);
        if (running && this.keepAwake)
            this._preventSuspend();
        else
            this._allowSuspend();
    }

    _preventSuspend() {
        if (!this._session || this._preventsSuspend)
            return;
        this._preventsSuspend = true;
        this._session.InhibitRemote(UUID, 0, _("A self-test is running"), INHIBIT_SUSPEND, (result, error) => {
            if (error) {
                global.logWarning("%s: %s".format(UUID, error.message));
                return;
            }
            this._awakeCookie = result[0];
            // The test may have ended before the answer arrived
            if (!this._preventsSuspend)
                this._allowSuspend();
        });
    }

    _allowSuspend() {
        this._preventsSuspend = false;
        if (this._awakeCookie === null)
            return;
        this._session.UninhibitRemote(this._awakeCookie, (result, error) => {
            if (error)
                global.logWarning("%s: %s".format(UUID, error.message));
        });
        this._awakeCookie = null;
    }

    // Warns before the last test ends, and shuts down when all tests are finished
    _planShutdown(running) {
        if (running) {
            this._stopTimer("_shutdownTimerId");
            this._shutdownTime = 0;
            const progress = [...this._disks.values()].map(disk => this.testProgress(disk)).filter(x => x && !x.finished);
            // The time that the last test still needs, if it is known for all of them
            const left = progress.every(x => x.left !== undefined) ? Math.max(...progress.map(x => x.left)) : Infinity;
            if (left > 2 * SHUTDOWN_WARNING_SECONDS)
                this._shutdownWarningTime = 0;
            if (left <= SHUTDOWN_WARNING_SECONDS && !this._shutdownWarningTime) {
                this._shutdownWarningTime = now();
                this._warnOfShutdown(SHUTDOWN_WARNING_SECONDS, _("The last self-test is almost finished. After that, the computer shuts down."));
            }
            return;
        }
        if (this._shutdownTimerId)
            return;
        // If the test ended earlier than expected, the user still gets the full time
        if (!this._shutdownWarningTime)
            this._shutdownWarningTime = now();
        const delay = Math.max(SHUTDOWN_DELAY_SECONDS, this._shutdownWarningTime + SHUTDOWN_WARNING_SECONDS - now());
        this._shutdownTime = now() + delay;
        this._shutdownTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
            this._shutdownTimerId = 0;
            this._shutDown();
            return GLib.SOURCE_REMOVE;
        });
        this._warnOfShutdown(delay, _("All self-tests are finished."));
        this._queueEvaluate();
    }

    _warnOfShutdown(seconds, text) {
        this._notify(_("The computer shuts down in about %s").format(durationText(seconds)), text, "shutdown",
            [[_("Do not shut down"), () => this._setShutdownAfterTests(false)]]);
    }

    _setShutdownAfterTests(shutdown) {
        this._shutdownAfterTests = shutdown;
        if (shutdown && this._bootId)
            this._state.shutdownBoot = this._bootId;
        else
            delete this._state.shutdownBoot;
        this._saveState();
        this._shutdownTime = 0;
        this._shutdownWarningTime = 0;
        if (!shutdown)
            this._stopTimer("_shutdownTimerId");
        this._queueEvaluate();
    }

    // The session manager asks all programs first. One with unsaved documents can stop the shutdown.
    async _shutDown() {
        this._shutdownAfterTests = false;
        delete this._state.shutdownBoot;
        this._saveState();
        this._shutdownTime = 0;
        this._allowSuspend();
        try {
            if (!this._session)
                throw new Error(_("The session manager does not answer."));
            // The method "Shutdown" would wait for an answer to its dialog, and nobody may be there
            await call(this._session, "RequestShutdown", null);
        } catch (e) {
            if (!this._removed)
                this._notify(_("The computer could not be shut down"), errorText(e), "caution");
        }
    }

    // Automatic self-tests

    _startSchedule(seconds) {
        this._stopTimer("_scheduleId");
        this._scheduleId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._scheduleId = 0;
            this._runSchedule();
            return GLib.SOURCE_REMOVE;
        });
    }

    _isLongTestRunning() {
        return [...this._disks.values()].some(disk => {
            const test = this.stateFor(disk).test;
            return test && test.type === "extended" && !(this.testProgress(disk) || {}).finished;
        });
    }

    _isDue(disk, type) {
        if (!(type === "short" ? this.autoShort : this.autoLong))
            return false;
        const results = this.stateFor(disk).results || {};
        const time = name => results[name] ? results[name].time : 0;
        // A long test includes everything that the short one does
        const last = type === "short" ? Math.max(time("short"), time("extended"), time("unknown")) : time("extended");
        const days = type === "short" ? this.autoShortDays
            : Math.max(MIN_LONG_TEST_DAYS, disk.kind === "ssd" ? this.autoLongDaysSsd : this.autoLongDays);
        return now() - last >= days * DAY_SECONDS;
    }

    // The drives that should be tested, the one that waits the longest first
    _dueDisks(type) {
        const lastAttempt = disk => (this.stateFor(disk).attempts || {})[type] || 0;
        return this._testableDisks().filter(disk => disk.loaded && this._isDue(disk, type))
            .sort((a, b) => lastAttempt(a) - lastAttempt(b));
    }

    dueText(disk) {
        if (!disk.loaded || !disk.health.test || this.needsPassword(disk))
            return "";
        const short = this._isDue(disk, "short"), long = this._isDue(disk, "extended");
        return short && long ? _("Short and long self-test are due") : short ? _("Short self-test is due")
            : long ? _("Long self-test is due") : "";
    }

    async _runSchedule() {
        if (this._power && this._power.on_battery)
            return;
        // Interrupted tests are not repeated right away
        const mayStart = (disk, type, days) =>
            !disk.asleep && now() - ((this.stateFor(disk).attempts || {})[type] || 0) >= days * DAY_SECONDS;

        if (!this._isLongTestRunning()) {
            const due = this._dueDisks("extended").filter(disk => mayStart(disk, "extended", 7));
            if (due.length)
                this._askForTests(await this.startTest(due.slice(0, 1), "extended", true), "extended");
        }
        if (this._removed)
            return;
        const due = this._dueDisks("short").filter(disk => mayStart(disk, "short", 1));
        if (due.length)
            this._askForTests(await this.startTest(due, "short", true), "short");
    }

    // Without the permission for automatic tests, the user has to start them
    _askForTests(disks, type) {
        const asked = this._state.asked || {};
        if (this._removed || !disks.length || now() - (asked[type] || 0) < DAY_SECONDS)
            return;
        this._state.asked = Object.assign({}, asked, { [type]: now() });
        this._saveState();
        this._notify(type === "extended" ? _("A long self-test is due") : _("A short self-test is due"),
            disks.map(disk => disk.model).join("\n") + "\n" + _("Your system asks for the password to start it."), "good",
            [[_("Start now"), () => this.startTest(disks, type)]]);
    }

    async enableSmart(disk) {
        try {
            await call(disk.ata, "SmartSetEnabled", new GLib.Variant("(ba{sv})", [true, {}]),
                Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, NO_TIMEOUT);
            this._check(disk, true);
        } catch (e) {
            if (!this._removed && !isCancelledByUser(e))
                this._notify(_("SMART could not be turned on: %s").format(disk.model), errorText(e), "caution");
        }
    }

    // The full report of smartctl includes the drive's error log, but reading it needs the administrator password

    openReport(disk) {
        this._runSmartctl(disk, ["-x"], output => this._showReport(disk, output));
    }

    readWithSmartctl(disk) {
        this._runSmartctl(disk, ["--json", "-x"], output => {
            const result = this._storeSmartctl(disk, output);
            if (result === "retry") {
                this.readWithSmartctl(disk);
                return;
            }
            if (result === "none") {
                delete this.stateFor(disk).deviceType;
                this._notify(_("No SMART values: %s").format(disk.model),
                    _("smartctl cannot read this drive either. The USB adapter probably does not pass on the data."), "caution");
                return;
            }
            this._evaluate();
            if (disk.health.status === "good")
                this._notify(_("SMART values read: %s").format(disk.model), Health.statusText("good"), "good");
        });
    }

    // Returns "stored", "none" if there are no values, or "retry" if another device type should be tried
    _storeSmartctl(disk, output) {
        const state = this.stateFor(disk);
        let data = null;
        try {
            const json = JSON.parse(output);
            // Some USB adapters are unknown to smartctl, but most of them understand this type
            const messages = json.smartctl && json.smartctl.messages ? json.smartctl.messages : [];
            if (!state.deviceType && messages.some(x => /USB bridge|-d option/i.test(x.string))) {
                state.deviceType = "sat";
                return "retry";
            }
            data = Health.fromSmartctl(json, disk.kind, disk.model);
        } catch (e) {
            global.logWarning("%s: %s".format(UUID, e.message));
        }
        if (!data)
            return "none";
        state.smartctl = data;
        this._lastCheckTime = now();
        this._saveState();
        return "stored";
    }

    // Only the folders of the system count, because these programs run as administrator
    async _findSmartctl() {
        this._smartctl = await firstFile(["/usr/sbin/smartctl", "/usr/bin/smartctl"]);
        if (!this._smartctl && !this._installer)
            this._installer = await firstFile(["/usr/bin/apt-get", "/usr/bin/pkcon"]);
        return this._smartctl;
    }

    // Installs smartmontools from the package sources of the system, which asks for the password in its own dialog
    _installSmartctl() {
        if (this._installing)
            return;
        const argv = this._installer.endsWith("apt-get")
            ? ["pkexec", this._installer, "install", "--yes", "--no-install-recommends", "smartmontools"]
            : [this._installer, "install", "--noninteractive", "smartmontools"];
        let process;
        try {
            process = startProcess(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (e) {
            this._notify(_("smartmontools could not be installed"), e.message, "caution");
            return;
        }
        this._installing = true;
        this._queueEvaluate();
        // Without the cancellable, because an installation has to run to its end
        process.communicate_utf8_async(null, null, async (source, result) => {
            let errors = "";
            try {
                [, , errors] = source.communicate_utf8_finish(result);
            } catch (e) {
                errors = e.message;
            }
            this._installing = false;
            await this._findSmartctl();
            if (this._removed)
                return;
            if (this._smartctl) {
                this._notify(_("smartmontools is installed"), _("The applet can now read more drives and create full reports."), "good");
                this._checkAll(false);
            } else if (source.get_exit_status() !== 126) {
                this._notify(_("smartmontools could not be installed"), errors.trim().slice(-300), "caution");
            }
            this._queueEvaluate();
        });
    }

    // Runs smartctl as administrator. The callback gets the output. Errors are shown to the user
    // unless there is a callback for them.
    async _runSmartctl(disk, options, callback, onError = null) {
        const smartctl = await this._findSmartctl();
        if (this._removed)
            return;
        if (!smartctl && onError) {
            onError();
            return;
        }
        if (!smartctl) {
            this._notify(_("smartctl is not installed"), _("Install the package “smartmontools” to use this function."), "caution",
                this._installer ? [[_("Install"), () => this._installSmartctl()]] : []);
            return;
        }
        const failed = (message, status) => {
            if (onError)
                onError(status);
            else if (!this._removed)
                this._notify(_("smartctl could not be run"), message, "caution");
        };
        const deviceType = this.stateFor(disk).deviceType;
        const argv = ["pkexec", smartctl, ...options, ...(deviceType ? ["-d", deviceType] : []), disk.device];
        let process;
        try {
            process = startProcess(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (e) {
            failed(e.message);
            return;
        }
        process.communicate_utf8_async(null, this._cancellable, (source, result) => {
            let output, errors;
            try {
                [, output, errors] = source.communicate_utf8_finish(result);
            } catch (e) {
                failed(e.message);
                return;
            }
            // smartctl also uses its exit code to report drive problems, so only the output counts.
            // pkexec exits with 126 if the user closes the password dialog.
            if (output)
                callback(output);
            else if (onError || source.get_exit_status() !== 126)
                failed(errors, source.get_exit_status());
        });
    }

    // The user's own folder, or the private folder of the session that is emptied by the system
    _reportFolder() {
        if (this.reportLocation !== "folder" || !this.reportFolder)
            return GLib.build_filenamev([GLib.get_user_runtime_dir(), UUID]);
        return this.reportFolder.startsWith("file://")
            ? Gio.File.new_for_uri(this.reportFolder).get_path() : this.reportFolder;
    }

    async _showReport(disk, text) {
        // Reports in the user's own folder are kept, so their names have a date
        const date = this.reportLocation === "folder" ? GLib.DateTime.new_now_local().format("-%Y-%m-%d-%H%M") : "";
        const name = "smartctl-%s%s.txt".format(disk.key.replace(/[^\w.-]/g, "_"), date);
        try {
            const file = await this._writeFile(this._reportFolder(), name, text);
            Gio.AppInfo.launch_default_for_uri(file.get_uri(), global.create_app_launch_context());
        } catch (e) {
            this._notify(_("The report could not be created"), e.message, "caution");
        }
    }

    // Files

    async _writeFile(folder, name, text) {
        await makeFolder(Gio.File.new_for_path(folder));
        const file = Gio.File.new_for_path(GLib.build_filenamev([folder, name]));
        await new Promise((resolve, reject) => {
            file.replace_contents_bytes_async(new GLib.Bytes(ByteArray.fromString(text)), null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null, (source, result) => {
                    try {
                        resolve(source.replace_contents_finish(result));
                    } catch (e) {
                        reject(e);
                    }
                });
        });
        return file;
    }

    _stateFolder() {
        return GLib.build_filenamev([GLib.get_user_state_dir(), UUID]);
    }

    _loadState() {
        return new Promise(resolve => {
            const path = GLib.build_filenamev([this._stateFolder(), "state.json"]);
            Cinnamon.get_file_contents_utf8(path, contents => {
                try {
                    const state = contents ? JSON.parse(contents) : null;
                    if (state && state.disks)
                        this._state = state;
                } catch (e) {
                    global.logWarning("%s: %s".format(UUID, e.message));
                }
                for (const disk of Object.values(this._state.disks)) {
                    // Versions before 1.3 only stored the last test
                    // Versions before 1.6.9 only stored the result of the last test
                    for (const [type, time] of Object.entries(disk.completed || {})) {
                        const isLast = disk.lastTest && disk.lastTest.type === type && disk.lastTest.time === time;
                        disk.results = Object.assign({ [type]: { status: isLast ? disk.lastTest.status : "", time } }, disk.results);
                    }
                    delete disk.completed;
                    delete disk.lastTest;
                    // Serious problems are announced again after every login
                    for (const key of Object.keys(disk.seen)) {
                        if (/^(failing|attribute|critical|selftest)/.test(key))
                            delete disk.seen[key];
                    }
                }
                resolve();
            });
        });
    }

    async _saveState() {
        if (this._saving) {
            this._saveAgain = true;
            return;
        }
        this._saving = true;
        do {
            this._saveAgain = false;
            try {
                await this._writeFile(this._stateFolder(), "state.json", JSON.stringify(this._state));
            } catch (e) {
                global.logWarning("%s: %s".format(UUID, e.message));
            }
        } while (this._saveAgain);
        this._saving = false;
    }

    // Applet events

    on_applet_clicked() {
        if (!this.menu.isOpen && this._manager)
            this._updateMenu();
        this.menu.toggle();
    }

    on_orientation_changed() {
        this._updatePanel();
    }

    on_applet_removed_from_panel() {
        this._removed = true;
        this._cancellable.cancel();
        this._allowSuspend();
        this._signals.disconnectAllSignals();
        for (const name of ["_rescanId", "_evaluateId", "_checkTimerId", "_testTimerId", "_scheduleId", "_missingId",
            "_checkingId", "_scrollId", "_shutdownTimerId"])
            this._stopTimer(name);
        this._manager = null;
        this.settings.finalize();
        this.menu.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new DiskHealthApplet(metadata, orientation, panelHeight, instanceId);
}
