const Applet = imports.ui.applet;
// System Monitor applet for Cinnamon.
// Developed with AI assistance from SubQ (OpenCode).
const Settings = imports.ui.settings;
const Tooltips = imports.ui.tooltips;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gtk = imports.gi.Gtk;
const Mainloop = imports.mainloop;
const Gettext = imports.gettext;

const UUID = 'sysmonitor@brunogiubilei';
Gettext.bindtextdomain(UUID, GLib.get_home_dir() + '/.local/share/locale');

function _(str) {
    return Gettext.dgettext(UUID, str);
}

const UPDATE_INTERVAL_SECONDS = 2;
const DEFAULT_ICON_SIZE = 16;

function readLines(path) {
    let lines = [];
    let stream = null;
    try {
        let file = Gio.File.new_for_path(path);
        stream = new Gio.DataInputStream({ base_stream: file.read(null) });
        let result;
        while ((result = stream.read_line_utf8(null)) !== null && result[0] !== null)
            lines.push(result[0]);
    } finally {
        if (stream)
            stream.close(null);
    }
    return lines;
}

function formatBytes(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    let decimals = unit >= 3 ? 1 : 0;
    return `${value.toFixed(decimals).replace('.', ',')} ${units[unit]}`;
}

function pickIcon(names) {
    let theme = Gtk.IconTheme.get_default();
    for (let name of names) {
        if (theme.has_icon(name))
            return name;
    }
    return names[names.length - 1];
}

class MetricItem {
    constructor(applet, title, iconName) {
        this._applet = applet; // used by PanelItemTooltip to follow orientation changes
        this.title = title;

        this.actor = new St.BoxLayout({
            style_class: 'sysmonitor-item',
            reactive: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER
        });

        this.icon = new St.Icon({
            icon_name: iconName,
            icon_type: St.IconType.SYMBOLIC,
            y_align: Clutter.ActorAlign.CENTER
        });

        this.label = new St.Label({
            text: '--%',
            style_class: 'sysmonitor-label',
            y_align: Clutter.ActorAlign.CENTER
        });

        this.actor.add(this.icon, { y_fill: false, y_align: Clutter.ActorAlign.CENTER });
        this.actor.add(this.label, { y_fill: false, y_align: Clutter.ActorAlign.CENTER });

        this.tooltip = new Tooltips.PanelItemTooltip(this, title, applet._orientation);
    }

    setIconSize(size) {
        this.icon.set_icon_size(size);
    }

    setValue(percent, detail) {
        let rounded = Math.max(0, Math.min(100, Math.round(percent)));
        this.label.set_text(`${rounded}%`);
        this.tooltip.set_text(`${this.title}: ${detail}`);

        this.actor.remove_style_class_name('sysmonitor-warning');
        this.actor.remove_style_class_name('sysmonitor-critical');
        if (rounded >= 90)
            this.actor.add_style_class_name('sysmonitor-critical');
        else if (rounded >= 75)
            this.actor.add_style_class_name('sysmonitor-warning');
    }

    destroy() {
        this.actor.destroy();
    }
}

class SysMonitorApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this.metadata = metadata;
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        this.actor.add_style_class_name('sysmonitor-applet-box');

        this.iconSize = DEFAULT_ICON_SIZE;
        this.refreshInterval = UPDATE_INTERVAL_SECONDS;
        this.diskPath = '/';
        this._timeoutId = 0;
        this._lastCpu = null;

        this.iconNames = {
            cpu: pickIcon(['xsi-cpu-symbolic', 'utilities-system-monitor-symbolic']),
            // xsi-ram-symbolic is visually almost identical to the CPU icon.
            ram: pickIcon(['ram-symbolic', 'xsi-ram-symbolic']),
            disk: pickIcon(['xsi-drive-harddisk-symbolic', 'drive-harddisk-symbolic'])
        };

        this.monitorBox = new St.BoxLayout({
            style_class: 'sysmonitor-box',
            y_align: Clutter.ActorAlign.CENTER
        });
        this.actor.add(this.monitorBox, {
            y_fill: false,
            y_align: Clutter.ActorAlign.CENTER
        });

        // St.BoxLayout doesn't apply the pack properties above reliably here,
        // so set the layout metadata explicitly to keep the box centered.
        let monitorMeta = this.actor.get_layout_manager().get_child_meta(this.actor, this.monitorBox);
        if (monitorMeta) {
            monitorMeta.x_align = Clutter.ActorAlign.CENTER;
            monitorMeta.y_align = Clutter.ActorAlign.CENTER;
            monitorMeta.x_fill = true;
            monitorMeta.y_fill = false;
        }

        this.metrics = {
            cpu: new MetricItem(this, _('CPU'), this.iconNames.cpu),
            ram: new MetricItem(this, _('RAM'), this.iconNames.ram),
            disk: new MetricItem(this, _('Disk'), this.iconNames.disk)
        };

        for (let key in this.metrics) {
            this.monitorBox.add(this.metrics[key].actor, {
                y_fill: false,
                y_align: Clutter.ActorAlign.CENTER
            });
        }

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._buildPopup();

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind('refresh-interval', 'refreshInterval', () => this.restartTimer());
        this.settings.bind('icon-size', 'iconSize', () => this.applyIconSize());
        this.settings.bind('disk-path', 'diskPath', () => this.update());

        this._onOrientationChanged(orientation);
        this.applyIconSize();
        this.update();
        this.restartTimer();
    }

    _addPopupChild(child) {
        this.popupBox.add(child);
        let meta = this.popupBox.get_layout_manager().get_child_meta(this.popupBox, child);
        if (meta) {
            meta.x_fill = true;
            meta.x_align = Clutter.ActorAlign.FILL;
        }
    }

    _buildPopup() {
        this.popupBox = new St.BoxLayout({ vertical: true, style_class: 'sysmonitor-popup' });
        this.popupWidgets = {};

        this._addPopupChild(new St.Label({
            text: _('System Monitor'),
            style_class: 'sysmonitor-popup-title'
        }));

        let rows = [
            ['cpu', 'CPU', this.iconNames.cpu],
            ['ram', 'RAM', this.iconNames.ram],
            ['disk', _('Disk'), this.iconNames.disk]
        ];

        for (let [key, title, iconName] of rows) {
            let row = new St.BoxLayout({ style_class: 'sysmonitor-popup-row' });

            let icon = new St.Icon({
                icon_name: iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: Math.round(26 * global.ui_scale),
                style_class: 'sysmonitor-popup-icon'
            });

            let textBox = new St.BoxLayout({ vertical: true, x_expand: true });
            let caption = new St.Label({ text: title, style_class: 'sysmonitor-popup-caption' });
            let detail = new St.Label({ text: '--', style_class: 'sysmonitor-popup-detail' });
            textBox.add(caption);
            textBox.add(detail);

            let percent = new St.Label({
                text: '--%',
                style_class: 'sysmonitor-popup-percent',
                y_align: Clutter.ActorAlign.CENTER
            });

            row.add(icon, { y_fill: false, y_align: Clutter.ActorAlign.CENTER });
            row.add(textBox, { x_expand: true, y_align: Clutter.ActorAlign.CENTER });
            row.add(percent, { y_fill: false, y_align: Clutter.ActorAlign.CENTER });

            this._addPopupChild(row);
            this.popupWidgets[key] = { detail: detail, percent: percent };
        }

        this._addPopupChild(new St.BoxLayout({ style_class: 'sysmonitor-popup-separator' }));
        this._addPopupChild(this._createActionRow(_('Refresh now'), () => this.update()));
        this._addPopupChild(this._createActionRow(_('Configure'), () => this.configureApplet()));

        this.menu.box.add(this.popupBox);
    }

    _createActionRow(text, callback) {
        let row = new St.BoxLayout({
            style_class: 'popup-menu-item sysmonitor-action',
            reactive: true,
            track_hover: true
        });
        row.add(new St.Label({ text: text, style_class: 'sysmonitor-action-label', x_expand: true }));
        row.connect('button-release-event', () => {
            this.menu.close();
            callback();
            return true;
        });
        return row;
    }

    _updatePopupMetric(key, percent, detail) {
        if (!this.popupWidgets || !this.popupWidgets[key])
            return;
        this.popupWidgets[key].percent.set_text(`${Math.round(percent)}%`);
        this.popupWidgets[key].detail.set_text(detail);
    }

    _onOrientationChanged(orientation) {
        if (!this.monitorBox)
            return;
        this.monitorBox.vertical = orientation === St.Side.LEFT || orientation === St.Side.RIGHT;
    }

    on_orientation_changed(orientation) {
        this._onOrientationChanged(orientation);
    }

    applyIconSize() {
        if (!this.metrics)
            return;
        let size = Math.max(8, Math.round((this.iconSize || DEFAULT_ICON_SIZE) * global.ui_scale));
        for (let key in this.metrics)
            this.metrics[key].setIconSize(size);
    }

    restartTimer() {
        if (this._timeoutId) {
            Mainloop.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }

        let interval = Math.max(1, this.refreshInterval || UPDATE_INTERVAL_SECONDS);
        this._timeoutId = Mainloop.timeout_add_seconds(interval, () => {
            this.update();
            return GLib.SOURCE_CONTINUE;
        });
    }

    update() {
        if (!this.metrics)
            return;

        let cpu;
        try {
            cpu = this.readCpu();
        } catch (e) {
            cpu = { percent: 0, detail: _('unavailable') };
        }
        this.metrics.cpu.setValue(cpu.percent, cpu.detail);
        this._updatePopupMetric('cpu', cpu.percent, cpu.detail);

        let ram;
        try {
            ram = this.readRam();
        } catch (e) {
            ram = { percent: 0, detail: _('unavailable') };
        }
        this.metrics.ram.setValue(ram.percent, ram.detail);
        this._updatePopupMetric('ram', ram.percent, ram.detail);

        let disk;
        try {
            disk = this.readDisk();
        } catch (e) {
            disk = { percent: 0, detail: _('unavailable') };
        }
        this.metrics.disk.setValue(disk.percent, disk.detail);
        this._updatePopupMetric('disk', disk.percent, disk.detail);
    }

    on_applet_clicked(event) {
        this.menu.toggle();
    }

    _readCpuRaw() {
        let line = readLines('/proc/stat').find(l => l.indexOf('cpu ') === 0);
        if (!line)
            return null;

        let values = line.trim().split(/\s+/).slice(1).map(v => parseInt(v, 10) || 0);
        let idle = (values[3] || 0) + (values[4] || 0); // idle + iowait
        let total = values.reduce((sum, value) => sum + value, 0);
        return { total: total, idle: idle };
    }

    readCpu() {
        let current = this._readCpuRaw();
        if (!current)
            return { percent: 0, detail: _('unavailable') };

        let percent = 0;
        if (this._lastCpu) {
            let totalDelta = current.total - this._lastCpu.total;
            let idleDelta = current.idle - this._lastCpu.idle;
            if (totalDelta > 0)
                percent = 100 * (totalDelta - idleDelta) / totalDelta;
        }
        this._lastCpu = current;

        return { percent: percent, detail: `${Math.round(percent)}% ${_('in use')}` };
    }

    readRam() {
        let values = {};
        for (let line of readLines('/proc/meminfo')) {
            let match = line.match(/^(\w+):\s+(\d+)/);
            if (match)
                values[match[1]] = parseInt(match[2], 10) * 1024;
        }

        let total = values.MemTotal || 0;
        let available = values.MemAvailable;
        if (available === undefined)
            available = (values.MemFree || 0) + (values.Buffers || 0) + (values.Cached || 0);

        let used = Math.max(0, total - available);
        let percent = total > 0 ? 100 * used / total : 0;
        return {
            percent: percent,
            detail: `${formatBytes(used)} / ${formatBytes(total)} (${Math.round(percent)}%)`
        };
    }

    readDisk() {
        let path = this.diskPath && this.diskPath.trim() ? this.diskPath.trim() : '/';
        let file = Gio.File.new_for_path(path);
        let info = file.query_filesystem_info('filesystem::size,filesystem::free', null);
        if (!info.has_attribute('filesystem::size') || !info.has_attribute('filesystem::free'))
            return { percent: 0, detail: `${_('unavailable')} (${path})` };
        let total = info.get_attribute_uint64('filesystem::size');
        let free = info.get_attribute_uint64('filesystem::free');
        let used = Math.max(0, total - free);
        let percent = total > 0 ? 100 * used / total : 0;
        return {
            percent: percent,
            detail: `${formatBytes(used)} / ${formatBytes(total)} (${Math.round(percent)}%) — ${path}`
        };
    }

    on_applet_removed_from_panel() {
        if (this._timeoutId) {
            Mainloop.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }

        if (this.settings) {
            this.settings.finalize();
            this.settings = null;
        }

        if (this.metrics) {
            for (let key in this.metrics)
                this.metrics[key].destroy();
            this.metrics = null;
        }

        if (this.menu) {
            this.menu.destroy();
            this.menu = null;
        }
        this.menuManager = null;
        this.popupWidgets = null;
        this.popupBox = null;
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new SysMonitorApplet(metadata, orientation, panelHeight, instanceId);
}
