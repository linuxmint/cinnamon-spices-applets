'use strict';

const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const { Cinnamon, Clutter, Gio, GLib, Meta, Pango, St } = imports.gi;
const ByteArray = imports.byteArray;
const Cairo = imports.cairo;
const Gettext = imports.gettext;
const Extension = imports.ui.extension;
const PopupMenu = imports.ui.popupMenu;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;
const extension = Extension.getCurrentExtension();
const Metrics = extension.imports.metrics;
const Temperature = extension.imports.temperature;
// Use a separate gettext lookup from Cinnamon's cached applet metadata lookup.
const LOCALE_DIR = GLib.build_filenamev([GLib.get_home_dir(), '.local', 'share', 'locale']) + '/';
Gettext.bindtextdomain(extension.meta.uuid, LOCALE_DIR);

function _(text) {
    return Gettext.dgettext(extension.meta.uuid, text);
}

const METRICS = [
    { id: 'cpu', label: 'CPU', title: _('Processor'), color: '#65E3B2', maximum: 100 },
    { id: 'ram', label: 'RAM', title: _('Memory'), color: '#BA9DFB', maximum: 100 },
    {
        id: 'net', label: 'NET', title: 'NET', color: '#71C7FF', secondaryColor: '#FF806B',
        directions: [
            { key: 'net-rx', symbol: '↓', name: _('Download') },
            { key: 'net-tx', symbol: '↑', name: _('Upload') },
        ],
    },
    {
        id: 'disk', label: 'HDD', title: 'HDD', color: '#FFC072', secondaryColor: '#54E6BA',
        directions: [
            { key: 'disk-read', symbol: 'R', name: _('Read') },
            { key: 'disk-write', symbol: 'W', name: _('Write') },
        ],
    },
    { id: 'temp', label: 'TMP', title: _('CPU temperature'), color: '#FF9C93', maximum: 110 },
];
const PROC_FILES = [
    ['cpu', '/proc/stat'],
    ['ram', '/proc/meminfo'],
    ['net', '/proc/net/dev'],
    ['disk', '/proc/diskstats'],
].map(([id, path]) => [id, Gio.File.new_for_path(path)]);
const CPU_CORE_COLORS = [
    0x65e3b2, 0x78a9ff, 0xffc072, 0xc796ff,
    0xff7c91, 0x5bddf3, 0xc5e975, 0xfe91db,
    0x9ea3ff, 0xf2e47a, 0x5ce5cf, 0xff929f,
    0x83ccff, 0xb9a7ff, 0xffa277, 0x86df88,
    0xf5a7c7, 0x80e7e5, 0xdcb7ff, 0xeecf8c,
    0x73c6ff, 0xd8ee9a, 0xf39670, 0x9cb8fd,
].map(color => [(color >> 16) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255]);
const TOPOLOGY_REFRESH_SECONDS = 60;
const PREVIEW_PANEL_GAP = 12;
const PREVIEW_SUMMARY_LINES = 3;
const AUTO_PREVIEW_SUSTAIN = 3;
const AUTO_PREVIEW_COOLDOWN = 10;
const AUTO_PREVIEW_PRIORITY = ['cpu', 'ram', 'net', 'disk', 'temp'];
const FONT_DEFAULTS = {
    'font-panel-caption': 9,
    'font-panel-value': 9,
    'font-preview-title': 15,
    'font-preview-apps': 12,
    'font-preview-summary': 11,
    'font-preview-scale': 10,
};
const APP_RANKINGS = {
    cpu: _('Top applications by CPU usage'),
    ram: _('Top applications by RAM usage (RSS)'),
    net: _('Top applications by TCP traffic'),
    disk: _('Top applications by disk I/O'),
    temp: _('Top applications by CPU usage'),
};

function readFile(file, cancellable) {
    return new Promise(resolve => {
        file.load_contents_async(cancellable, (source, result) => {
            try {
                const [, contents] = source.load_contents_finish(result);
                resolve(ByteArray.toString(contents));
            } catch (_) {
                resolve('');
            }
        });
    });
}

function deviceExists(path, cancellable) {
    return new Promise(resolve => {
        const file = Gio.File.new_for_path(path);
        file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT,
            cancellable, (source, result) => {
                try {
                    const info = source.query_info_finish(result);
                    resolve(info !== null);
                } catch (_) {
                    resolve(false);
                }
            });
    });
}

const DECIMAL_FORMATS = [0, 1, 2].map(maximumFractionDigits =>
    new Intl.NumberFormat(undefined, { maximumFractionDigits, useGrouping: false }));

function decimal(number, digits = 1) {
    return DECIMAL_FORMATS[digits].format(number);
}

function shortSpeed(bytes) {
    if (bytes >= 1000 ** 3)
        return decimal(bytes / 1000 ** 3, 0) + _('G');
    if (bytes >= 1000 ** 2)
        return decimal(bytes / 1000 ** 2, 0) + _('M');
    if (bytes >= 1000)
        return decimal(bytes / 1000, 0) + _('K');
    return String(Math.round(bytes));
}

function speed(bytes) {
    if (bytes >= 1000 ** 3)
        return decimal(bytes / 1000 ** 3) + _(' GB/s');
    if (bytes >= 1000 ** 2)
        return decimal(bytes / 1000 ** 2) + _(' MB/s');
    if (bytes >= 1000)
        return decimal(bytes / 1000) + _(' kB/s');
    return Math.round(bytes) + _(' B/s');
}

function memory(bytes) {
    return decimal(bytes / 1024 ** 3) + _(' GB');
}

function formatValue(metric, value, compact = false) {
    if (metric.id === 'temp')
        return Math.round(value) + (compact ? '°' : ' °C');
    if (metric.maximum)
        return Math.round(value) + '%';
    return compact ? shortSpeed(value) : speed(value);
}

function readColor(value, fallback) {
    const [valid, color] = Clutter.Color.from_string(value);
    return valid ? color : Clutter.Color.from_string(fallback)[1];
}

function label(styleClass, text = '') {
    return new St.Label({ style_class: styleClass, text, y_align: Clutter.ActorAlign.CENTER });
}

function colorMarkup(text, rgb) {
    const escaped = GLib.markup_escape_text(text, -1);
    if (!rgb)
        return escaped;
    const hex = rgb.map(component => component.toString(16).padStart(2, '0')).join('');
    return '<span foreground="#' + hex + '">' + escaped + '</span>';
}

function updateMarkup(actor, markup) {
    if (actor.markup !== markup) {
        actor.markup = markup;
        actor.clutter_text.set_markup(markup);
    }
}

function chartFrame(chart, grid) {
    const frame = new St.Widget({
        layout_manager: new Clutter.BinLayout(), x_expand: true, clip_to_allocation: true,
    });
    for (const layer of [grid, chart]) {
        layer.x_expand = true;
        layer.y_expand = true;
        frame.add_child(layer);
    }
    return frame;
}

function row(left, right) {
    const box = new St.BoxLayout();
    left.x_expand = true;
    box.add_child(left);
    box.add_child(right);
    return box;
}

class MintMonitor extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.actor.add_style_class_name('mint-monitor');
        this.panelHeight = panelHeight;
        this.cards = new Map();
        this.selected = null;
        this.previous = null;
        this.snapshot = {};
        this.temperatureSensors = null;
        this.deviceCache = { net: new Map(), disk: new Map() };
        this.deviceSelection = { net: new Set(), disk: new Set() };
        this.nextTopologyRefresh = 0;
        this.samplingRevision = 0;
        this.activeMetrics = new Set();
        this.previewAlerts = new Map();
        this.topAppsPath = GLib.build_filenamev([metadata.path, 'top_apps.py']);
        this.setupContextMenu(metadata.uuid);
        this.cancellable = new Gio.Cancellable();

        // Two managed menus on the same actor can switch during focus changes and strand a grab.
        this.menu = this._applet_context_menu;
        const anchoredPosition = this.menu._calculatePosition.bind(this.menu);
        this.menu._calculatePosition = () => {
            if (!this.selected)
                return anchoredPosition();
            const gesture = this.previewResize ?? this.previewDrag;
            if (gesture?.position)
                return gesture.position;

            let position = this.previewPosition;
            if (!position) {
                const [x, y] = anchoredPosition();
                const gap = PREVIEW_PANEL_GAP * global.ui_scale;
                const offset = this.menu._orientation === St.Side.BOTTOM ? -gap : gap;
                position = [x, y + offset];
            }
            if (!this.menu.actor.visible)
                this.menu.box.show();
            const [, , width, height] = this.menu.actor.get_preferred_size();
            return this.clampPreviewPosition(position, width, height);
        };
        this.contextItems = [];
        this.menu.connect('open-state-changed', (_menu, open) => {
            this.updateSelection();
            if (open)
                this.updatePinnedOverlay();
            if (!open && !this.changingPreviewMode) {
                this.finishPreviewDrag(false);
                this.finishPreviewResize(false);
                this.resetPreviewMode();
                this.stopTopApps();
                if (!this.menu.animating)
                    this.resetMenu();
            }
        });
        this.menu.connect('menu-animated-closed', () => this.resetMenu());
        this.detailSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this.detailSection);
        this.detailSection.actor.hide();

        const details = new St.BoxLayout({
            vertical: true, x_expand: true, y_expand: true,
            natural_width: 250 * global.ui_scale,
            style: 'padding: 5px 10px 8px; spacing: 6px; min-width: 210px;',
        });
        this.detailTitle = label('mint-monitor-heading');
        this.detailValue = label('mint-monitor-detail-value');
        this.detailSummary = label('mint-monitor-summary');
        this.detailSummary.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.detailChart = new St.DrawingArea({ min_height: 36 * global.ui_scale, natural_height: 68 * global.ui_scale });
        this.detailGrid = new St.DrawingArea();
        this.detailGrid.connect('repaint', area => this.paintGrid(area));
        this.detailChart.connect('repaint', area => {
            const card = this.cards.get(this.selected);
            if (card)
                this.paint(area, card, true);
        });
        this.detailChart.connect('notify::mapped', chart => this.redrawChart(chart, this.cards.get(this.selected), true));
        details.add_child(this.buildTopApps());
        const heading = row(this.detailTitle, this.detailValue);
        heading.set_style('spacing: 8px;');
        this.addPreviewDragHandle(heading);
        details.add_child(heading);
        const plot = new St.BoxLayout({ y_expand: true, style: 'spacing: 4px;' });
        plot.add_child(chartFrame(this.detailChart, this.detailGrid));
        this.detailAxis = new St.BoxLayout({ vertical: true });
        this.detailAxisTop = label('mint-monitor-footer', '100%');
        this.detailAxisBottom = label('mint-monitor-footer', '0%');
        this.detailAxisTop.x_align = Clutter.ActorAlign.END;
        this.detailAxisBottom.x_align = Clutter.ActorAlign.END;
        this.detailAxis.add_child(this.detailAxisTop);
        this.detailAxis.add_child(new St.Widget({ y_expand: true }));
        this.detailAxis.add_child(this.detailAxisBottom);
        plot.add_child(this.detailAxis);
        this.detailBody = new St.BoxLayout({ vertical: true, y_expand: true, style: 'spacing: 6px;' });
        this.detailBody.add_child(plot);
        this.detailBody.add_child(this.detailSummary);
        details.add_child(this.detailBody);
        const preview = new St.Widget({ layout_manager: new Clutter.BinLayout(), y_expand: true });
        preview.add_child(details);
        this.addPreviewResizeHandle(preview, false, true, Cinnamon.Cursor.RESIZE_TOP);
        this.addPreviewResizeHandle(preview, true, false, Cinnamon.Cursor.RESIZE_RIGHT);
        this.addPreviewResizeHandle(preview, true, true, Cinnamon.Cursor.RESIZE_TOP_RIGHT);
        this.detailSection.box.y_expand = true;
        this.detailSection.box.add_child(preview);

        for (const metric of METRICS)
            this.addMetric(metric);
        this.emptyLabel = label('mint-monitor-caption', 'Mint Monitor');
        this.actor.add_child(this.emptyLabel);

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        const position = this.settings.getValue('preview-position');
        this.previewPosition = Array.isArray(position) && position.length === 2 &&
            position.every(Number.isFinite) ? position : null;
        const size = this.settings.getValue('preview-size');
        this.previewSize = Array.isArray(size) && size.length === 2 &&
            size.every(value => Number.isFinite(value) && value > 0) ? size : null;
        const keys = ['metric-width', 'chart-height', 'fill', 'activity-colors', 'auto-preview',
            'interval', 'history', 'interfaces', 'disks', ...Object.keys(FONT_DEFAULTS)];
        for (const { id, directions } of METRICS) {
            keys.push(id, id + '-color', id + '-red', id + '-alert');
            for (const direction of directions ?? [])
                keys.push(direction.key);
            if (directions)
                keys.push(directions[1].key + '-color');
        }
        for (const key of keys)
            this.settings.bind(key, key, () => this.updateSettings(key));
        this.updateSettings();
    }

    openSystemMonitor() {
        const apps = Cinnamon.AppSystem.get_default();
        const desktopIds = ['org.x.superlight.desktop', 'org.gnome.SystemMonitor.desktop',
            'gnome-system-monitor.desktop', 'mate-system-monitor.desktop', 'xfce4-taskmanager.desktop'];
        const app = desktopIds.map(id => apps.lookup_app(id)).find(Boolean);
        if (!app) {
            Main.notify('Mint Monitor', _('No graphical system monitor found.'));
            return;
        }

        const info = app.get_app_info();
        if (app.get_id() === 'org.x.superlight.desktop' && info.list_actions().includes('resources'))
            info.launch_action('resources', global.create_app_launch_context());
        else
            app.activate();
    }

    setupContextMenu(uuid) {
        const monitor = new PopupMenu.PopupMenuItem(_('Open System Monitor'));
        monitor.connect('activate', () => this.openSystemMonitor());
        this._applet_context_menu.addMenuItem(monitor);

        const restart = new PopupMenu.PopupMenuItem(_('Restart Mint Monitor'));
        restart.connect('activate', () => {
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                Extension.reloadExtension(uuid, Extension.Type.APPLET);
                return GLib.SOURCE_REMOVE;
            });
        });
        this._applet_context_menu.addMenuItem(restart);
    }

    addMetric(metric) {
        const button = new St.Button({
            can_focus: true,
            x_fill: true,
            y_fill: true,
            style_class: 'mint-monitor-metric',
            style: 'padding: 1px 1.5px;',
        });
        button.accessible_name = metric.title;
        const stack = new St.BoxLayout({
            vertical: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const caption = label('mint-monitor-caption', metric.label);
        caption.x_align = Clutter.ActorAlign.START;
        caption.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const value = label('mint-monitor-value', '—');
        const header = new St.BoxLayout();
        header.add_child(caption);
        header.add_child(value);
        const chart = new St.DrawingArea();
        const grid = new St.DrawingArea();
        grid.connect('repaint', area => this.paintGrid(area, false));
        stack.add_child(header);
        stack.add_child(chartFrame(chart, grid));
        button.set_child(stack);
        this.actor.add_child(button);

        const card = { metric, button, header, caption, value, chart, samples: [], current: null };
        this.cards.set(metric.id, card);
        chart.connect('repaint', area => this.paint(area, card, false));
        chart.connect('notify::mapped', () => this.redrawChart(chart, card));
        button.connect('clicked', () => this.queueDetails(metric.id, Clutter.get_current_event()));
        button.reactive = this._draggable.inhibit;
    }

    _setAppletReactivity() {
        super._setAppletReactivity();
        // Metric buttons consume presses, so let the applet receive them in panel edit mode.
        // The base constructor can call this before the cards exist.
        for (const { button } of this.cards?.values() ?? [])
            button.reactive = this._draggable.inhibit;
    }

    on_applet_added_to_panel() {
        Gettext.bindtextdomain(extension.meta.uuid, LOCALE_DIR);
        this.attached = true;
        this.on_panel_height_changed();
        this.updateTimer();
    }

    on_panel_height_changed() {
        if (this.panel)
            this.panelHeight = this.panel.get_height();
        const scale = global.ui_scale;
        // Keep the text readable at the narrower panel widths.
        const available = this['metric-width'] - 5 * this.panelFontSize - 1;
        const inset = Math.max(0, Math.min(2, available / 4));
        const headerStyle = `padding: 0 ${Math.floor(inset / 2)}px 0 ${inset}px; spacing: ${2 * inset}px;`;
        for (const { chart, header } of this.cards.values()) {
            if (header.style !== headerStyle)
                header.style = headerStyle;
            const estimatedTextHeight = Math.ceil(this.panelFontSize * 1.35) * scale;
            const textHeight = header.mapped ? header.get_preferred_height(-1)[1] : estimatedTextHeight;
            const headerSpace = Math.max(16 * scale, textHeight + 2 * scale);
            chart.set_height(Math.max(3, Math.min(this['chart-height'] * scale, this.panelHeight - headerSpace)));
        }
    }

    _onButtonPressEvent(actor, event) {
        const button = event.get_button();
        if (this.previewPinned && button < 3 && this._applet_enabled && this._draggable.inhibit) {
            if (button === 1)
                this.on_applet_clicked(event);
            return Clutter.EVENT_STOP;
        }
        if (button === 3) {
            this.cancelPendingClick();
            if (this.selected) {
                this.menu.close(false);
                this.resetMenu();
            }
        }
        return super._onButtonPressEvent(actor, event);
    }

    on_applet_clicked(event) {
        const first = [...this.cards.values()].find(card => card.button.visible);
        if (first)
            this.queueDetails(first.metric.id, event);
    }

    on_applet_removed_from_panel() {
        this.attached = false;
        this.stopTimer();
        this.cancelPendingClick();
        if (this.pendingPin)
            GLib.source_remove(this.pendingPin);
        this.cancellable.cancel();
        this.stopTopApps();
        this.finishPreviewDrag(false);
        this.finishPreviewResize(false);
        this.settings.finalize();
        this.menu.close(false);
        this.resetPreviewMode();
        this.pinTooltip.destroy();
        this.closeTooltip.destroy();
        this.menu.destroy();
    }

    updateFonts() {
        const font = key => {
            const value = this[key];
            const max = key.startsWith('font-panel-') ? 16 : 24;
            return Number.isFinite(value) ? Math.max(7, Math.min(max, value)) : FONT_DEFAULTS[key];
        };
        const apply = (size, ...actors) => {
            const style = 'font-size: ' + size + 'px;';
            for (const actor of actors) {
                if (actor.style !== style)
                    actor.style = style;
            }
        };
        const captionSize = font('font-panel-caption');
        const valueSize = font('font-panel-value');
        this.panelFontSize = Math.max(captionSize, valueSize);
        for (const { caption, value } of this.cards.values()) {
            apply(captionSize, caption);
            apply(valueSize, value);
        }
        apply(captionSize, this.emptyLabel);
        apply(font('font-preview-title'), this.detailTitle, this.detailValue);
        apply(font('font-preview-apps'), ...this.topRows.flatMap(item => [item.name, item.value]));
        apply(font('font-preview-summary'), this.detailSummary);
        apply(font('font-preview-scale'), this.topHint, this.detailAxisTop, this.detailAxisBottom);

        // NET arrows can use a fallback font with taller line metrics.
        const summaryLayout = Pango.Layout.new(this.detailSummary.clutter_text.get_pango_context());
        summaryLayout.set_font_description(this.detailSummary.get_theme_node().get_font());
        summaryLayout.set_text('Дg↑↓', -1);
        const [, lineHeight] = summaryLayout.get_pixel_size();
        this.detailSummaryLineHeight = lineHeight;
        const [minChartHeight, chartHeight] = this.detailChart.get_preferred_height(-1);
        const axisHeight = this.detailAxisTop.get_preferred_height(-1)[0] + this.detailAxisBottom.get_preferred_height(-1)[0];
        const spacing = this.detailBody.get_theme_node().get_length('spacing');
        // Share the same vertical space between the chart and its details in every preview.
        const footerHeight = spacing + PREVIEW_SUMMARY_LINES * lineHeight;
        this.detailBody.min_height = Math.max(minChartHeight, axisHeight) + footerHeight;
        this.detailBody.natural_height = Math.max(chartHeight, axisHeight) + footerHeight;
    }

    updateSettings(key) {
        if (!key || key.startsWith('font-')) {
            this.updateFonts();
            if (key) {
                this.on_panel_height_changed();
                if (this.menu.isOpen && this.selected) {
                    this.renderDetails();
                    if (!this.previewResize)
                        this.applyPreviewSize();
                }
                return;
            }
        }

        if (key === 'auto-preview') {
            this.previewAlerts.clear();
            if (!this['auto-preview'] && this.automaticPreview)
                this.menu.close(false);
        } else if (key?.endsWith('-alert')) {
            this.previewAlerts.delete(key.slice(0, -6));
        }

        const changedSource = key === 'interfaces' ? 'net' : key === 'disks' ? 'disk' : null;
        if (!key || changedSource) {
            this.deviceSelection.net = new Set(this.interfaces.split(/[\s,]+/).filter(Boolean));
            this.deviceSelection.disk = new Set(this.disks.split(/[\s,]+/).filter(Boolean));
        }
        if (changedSource && this.previous)
            this.previous[changedSource] = null;

        const history = Number(this.history);
        this.historySeconds = Number.isFinite(history) ? Math.max(30, Math.min(300, history)) : 60;
        const activeMetrics = new Set();
        for (const [id, card] of this.cards) {
            const { directions, color, secondaryColor } = card.metric;
            if (id === changedSource) {
                card.samples = [];
                card.current = null;
                this.previewAlerts.delete(id);
            }
            card.color = readColor(this[id + '-color'], color);
            if (directions)
                card.secondaryColor = readColor(this[directions[1].key + '-color'], secondaryColor);
            card.channels = directions?.flatMap(({ key }, index) => this[key] ? [index] : []);
            card.button.visible = this[id] && (!directions || card.channels.length > 0);
            if (card.button.visible)
                activeMetrics.add(id);
            if (card.button.visible !== this.activeMetrics.has(id)) {
                card.current = null;
                this.previewAlerts.delete(id);
                if (this.previous)
                    this.previous[id] = null;
            }
            card.button.set_width(this['metric-width'] * global.ui_scale);
            this.updateChartScale(card);
        }
        if (changedSource || activeMetrics.size !== this.activeMetrics.size ||
            [...activeMetrics].some(id => !this.activeMetrics.has(id)))
            this.samplingRevision++;
        this.activeMetrics = activeMetrics;
        this.emptyLabel.visible = activeMetrics.size === 0;
        this.on_panel_height_changed();
        if (this.selected && !activeMetrics.has(this.selected))
            this.menu.close(false);

        this.render();
        this.updateTopApps();
        this.updateTimer(key === 'interval');
    }

    updateChartScale(card) {
        const { samples, metric, channels } = card;
        const cutoff = (samples.at(-1)?.time ?? 0) - this.historySeconds;
        while (samples.length && samples[0].time < cutoff)
            samples.shift();
        card.scaleMaximum = Metrics.plotMaximum(samples, metric.maximum, channels);
    }

    updateTimer(restart = false) {
        if (!this.attached)
            return;
        if (restart || this.activeMetrics.size === 0)
            this.stopTimer();
        if (this.activeMetrics.size === 0) {
            this.previous = null;
            return;
        }
        if (this.timer)
            return;

        const interval = Number(this.interval);
        this.pollInterval = Number.isFinite(interval) ? Math.max(0.5, Math.min(5, interval)) : 1;
        this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(this.pollInterval * 1000), () => {
            this.sample();
            return GLib.SOURCE_CONTINUE;
        });
        this.sample();
    }

    stopTimer() {
        if (this.timer) {
            GLib.source_remove(this.timer);
            this.timer = 0;
        }
    }

    async sample() {
        if (this.reading || this.cancellable.is_cancelled() || this.activeMetrics.size === 0)
            return;
        this.reading = true;
        const active = this.activeMetrics;
        const revision = this.samplingRevision;
        try {
            if (active.has('temp') && this.temperatureSensors === null)
                this.temperatureSensors = await Temperature.findSensors(readFile, this.cancellable);
            const sensors = active.has('temp') ? this.temperatureSensors : [];
            const [cpuText, memText, netText, diskText, ...temperatures] = await Promise.all([
                ...PROC_FILES.map(([id, file]) => active.has(id) ? readFile(file, this.cancellable) : null),
                ...sensors.map(sensor => readFile(sensor.file, this.cancellable)),
            ]);
            if (this.cancellable.is_cancelled() || revision !== this.samplingRevision)
                return;

            const now = GLib.get_monotonic_time() / 1e6;
            if (now >= this.nextTopologyRefresh) {
                for (const cache of Object.values(this.deviceCache))
                    cache.clear();
                this.nextTopologyRefresh = now + TOPOLOGY_REFRESH_SECONDS;
            }

            const [net, disk] = await Promise.all([
                netText === null ? null : Metrics.selectDevices(Metrics.parseNetwork(netText),
                    this.deviceSelection.net, this.deviceCache.net, async name =>
                        name !== 'lo' && !await deviceExists('/sys/devices/virtual/net/' + name, this.cancellable)),
                diskText === null ? null : Metrics.selectDevices(Metrics.parseDisks(diskText),
                    this.deviceSelection.disk, this.deviceCache.disk, async name =>
                        await deviceExists('/sys/block/' + name, this.cancellable) &&
                            !await deviceExists('/sys/devices/virtual/block/' + name, this.cancellable)),
            ]);
            if (this.cancellable.is_cancelled() || revision !== this.samplingRevision)
                return;

            const cpu = cpuText === null ? null : Metrics.parseCpu(cpuText);
            const ram = memText === null ? null : Metrics.parseMemory(memText);
            const reading = Temperature.hottest(sensors, temperatures);
            const previous = this.previous;
            const elapsed = previous ? now - previous.time : 0;
            const values = {
                cpu: Metrics.cpuLoad(previous?.cpu?.get('cpu'), cpu?.get('cpu')),
                ram: ram ? 100 * ram.used / ram.total : null,
                net: net ? Metrics.rates(previous?.net, net, elapsed) : null,
                disk: disk ? Metrics.rates(previous?.disk, disk, elapsed) : null,
                temp: reading?.value ?? null,
            };
            this.snapshot = { ram, net, disk, temperature: reading };
            this.previous = { time: now, cpu, net, disk };
            for (const id of active) {
                const card = this.cards.get(id);
                const last = card.samples.at(-1);
                if (last && now - last.time > this.pollInterval * 3)
                    card.samples.push({ time: now - this.pollInterval, value: null });
                card.current = values[id];
                const sample = { time: now, value: card.current };
                if (id === 'cpu')
                    sample.cores = Metrics.cpuCoreLoads(previous?.cpu, cpu);
                card.samples.push(sample);
                this.updateChartScale(card);
            }
            this.render();
            if (this['auto-preview']) {
                if (elapsed > this.pollInterval * 3) {
                    for (const [id, state] of this.previewAlerts) {
                        if (state.shown)
                            state.recoverySince = null;
                        else
                            this.previewAlerts.delete(id);
                    }
                }
                this.checkPreviewAlerts(now);
            }
        } catch (error) {
            global.logError(error);
        } finally {
            this.reading = false;
        }
    }

    checkPreviewAlerts(now) {
        if (!this['auto-preview'])
            return;
        let next;
        let closeCurrent = false;
        for (const id of AUTO_PREVIEW_PRIORITY) {
            if (!this.activeMetrics.has(id))
                continue;
            const card = this.cards.get(id);
            const value = this.titleReading(card);
            const threshold = this[id + '-alert'] * (card.metric.directions ? 1e6 : 1);
            const shownAutomatically = this.automaticPreview && this.selected === id;
            const previous = this.previewAlerts.get(id) ??
                (shownAutomatically ? { since: now, shown: true, recoverySince: null } : null);
            const state = Metrics.previewAlertState(previous, value, threshold, now);
            if (!state) {
                this.previewAlerts.delete(id);
                if (shownAutomatically)
                    closeCurrent = true;
                continue;
            }

            this.previewAlerts.set(id, state);
            if (state.shown || value <= threshold || now - state.since < AUTO_PREVIEW_SUSTAIN)
                continue;
            if (this.menu.isOpen && this.selected === id) {
                state.shown = true;
                continue;
            }
            next ??= { id, state };
        }

        if (closeCurrent) {
            this.menu.close(false);
            return;
        }

        if (!next || now < (this.nextAutoPreview ?? 0) || this.menu.isOpen || this.menu.animating ||
            this.pendingClick || !this.actor.mapped || Main.modalCount > 0 ||
            Main.screensaverController?.active || global.menuStack?.length)
            return;

        this.toggleDetails(next.id, true);
        if (this.menu.isOpen) {
            next.state.shown = true;
            this.nextAutoPreview = now + AUTO_PREVIEW_COOLDOWN;
        }
    }

    setPassivePreview(passive) {
        this._menuManager.shouldGrab = !passive;
        const visibleInFullscreen = passive && Boolean(this.previewPinned);
        if (passive === Boolean(this.previewChrome) && visibleInFullscreen === Boolean(this.previewChromeFullscreen))
            return;

        if (this.previewChrome)
            Main.layoutManager.untrackChrome(this.menu.actor);
        // A non-modal popup still needs its own click region on X11.
        if (passive)
            Main.layoutManager.trackChrome(this.menu.actor, {
                affectsInputRegion: true, affectsStruts: false, visibleInFullscreen,
            });
        this.previewChrome = passive;
        this.previewChromeFullscreen = visibleInFullscreen;
    }

    updatePinnedOverlay() {
        const pinned = this.previewPinned && this.menu.isOpen;
        if (pinned && !this.pinFullscreenSignal && !Meta.is_wayland_compositor()) {
            this.pinFullscreenSignal = global.display.connect('in-fullscreen-changed',
                () => this.updatePinnedCompositing());
            this.pinPositionSignal = this.menu.actor.connect('notify::allocation',
                () => this.updatePinnedCompositing());
        } else if (!pinned && this.pinFullscreenSignal) {
            global.display.disconnect(this.pinFullscreenSignal);
            this.menu.actor.disconnect(this.pinPositionSignal);
            this.pinFullscreenSignal = 0;
            this.pinPositionSignal = 0;
        }
        this.updatePinnedCompositing();
    }

    updatePinnedCompositing() {
        let needed = false;
        if (this.pinFullscreenSignal && this.previewPinned && this.menu.isOpen) {
            const monitor = Main.layoutManager.findMonitorForActor(this.menu.actor);
            needed = monitor != null && global.display.get_monitor_in_fullscreen(monitor.index);
        }
        if (needed === Boolean(this.pinCompositing))
            return;
        // An unredirected fullscreen X11 window bypasses Cinnamon's overlay.
        if (needed)
            Meta.disable_unredirect_for_display(global.display);
        else
            Meta.enable_unredirect_for_display(global.display);
        this.pinCompositing = needed;
    }

    setPinState(pinned) {
        if (this.previewPinned === pinned)
            return;
        this.previewPinned = pinned;
        this.pinButton.checked = pinned;
        this.pinButton.get_child().icon_name = pinned ? 'xapp-unpin-symbolic' : 'xapp-pin-symbolic';
        const text = pinned ? _('Unpin preview') : _('Pin preview');
        this.pinButton.accessible_name = text;
        this.pinTooltip.set_text(text);
        if (this.previewChrome)
            this.setPassivePreview(true);
        this.updatePinnedOverlay();
    }

    resetPreviewMode() {
        this.automaticPreview = false;
        this.setPinState(false);
        this.setPassivePreview(false);
        this.pinTooltip.hide();
        this.closeTooltip.hide();
    }

    togglePreviewPin() {
        if (!this.menu.isOpen || !this.selected)
            return;

        const pinned = !this.previewPinned;
        if (pinned && this.automaticPreview) {
            this.automaticPreview = false;
            this.setPinState(true);
            return;
        }

        // Reopening the same menu lets Cinnamon release or restore its grab.
        this.changingPreviewMode = true;
        try {
            this.menu.close(false);
            this.setPinState(pinned);
            this.setPassivePreview(pinned);
            this.menu.open(false);
        } finally {
            this.changingPreviewMode = false;
        }
        if (!this.menu.isOpen) {
            this.resetPreviewMode();
            this.stopTopApps();
            this.resetMenu();
        }
    }

    cancelPendingClick() {
        if (this.pendingClick) {
            GLib.source_remove(this.pendingClick);
            this.pendingClick = 0;
        }
    }

    queueDetails(id, event) {
        const type = event?.type();
        const pointer = type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE;
        const clickCount = pointer ? event.get_click_count() : 0;
        const doubleClick = clickCount === 2 && this.pendingClick;
        this.cancelPendingClick();

        if (doubleClick) {
            if (!this.previewPinned)
                this.menu.close(false);
            this.openSystemMonitor();
            return;
        }
        if (clickCount > 2)
            return;

        const showDetails = () => {
            this.pendingClick = 0;
            if (this.cards.get(id).button.visible)
                this.toggleDetails(id);
            return GLib.SOURCE_REMOVE;
        };
        // Delay pointer previews until a second click can no longer turn them into a launch.
        this.pendingClick = pointer
            ? GLib.timeout_add(GLib.PRIORITY_DEFAULT, Clutter.Settings.get_default().double_click_time, showDetails)
            : GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, showDetails);
    }

    toggleDetails(id, automatic = false) {
        if (this.selected === id && this.menu.isOpen) {
            if (!this.previewPinned)
                this.menu.close(true);
            return;
        }
        if (this.automaticPreview)
            this.menu.close(false);
        if (!this.selected) {
            this.contextItems = this.menu._getMenuItems().filter(item =>
                item !== this.detailSection && item.actor.visible);
            for (const item of this.contextItems)
                item.actor.hide();
            this.menu.box.add_style_class_name('mint-monitor-preview');
            this.detailSection.actor.show();
        }
        this.selected = id;
        const { button, metric } = this.cards.get(id);
        this.detailTitle.x_expand = Boolean(metric.directions);
        this.detailChart.accessible_name = id === 'cpu' ?
            _('Logical processor and total CPU usage, from 0 to 100 percent') : metric.title;
        this.renderDetails();
        if (!this.menu.isOpen)
            this.applyPreviewSize();
        this.menu.shiftToPosition(button.x + button.width / 2);
        if (automatic) {
            // A background warning must not claim keyboard or pointer input.
            this.automaticPreview = true;
            this.setPassivePreview(true);
        }
        this.menu.open(false);
        if (automatic && !this.menu.isOpen)
            this.resetPreviewMode();
        this.updateSelection();
        this.updateTopApps();
    }

    resetMenu() {
        if (this.changingPreviewMode || !this.selected || this.menu.isOpen)
            return;
        this.selected = null;
        this.detailSection.actor.hide();
        this.menu.actor.set_size(-1, -1);
        this.menu.box.remove_style_class_name('mint-monitor-preview');
        for (const item of this.contextItems)
            item.actor.show();
        this.contextItems = [];
        this.menu.shiftToPosition(-1);
    }

    updateSelection() {
        for (const [id, card] of this.cards)
            card.button.checked = this.menu.isOpen && this.selected === id;
    }

    previewWorkArea([x, y], width, height, monitorIndex) {
        const layout = Main.layoutManager;
        const monitorAtPosition = monitorIndex ?? layout.findMonitorIndexAt(x + width / 2, y + height / 2);
        const index = monitorAtPosition >= 0 ? monitorAtPosition : layout.findMonitorForActor(this.actor).index;
        return layout.getWorkAreaForMonitor(index);
    }

    clampPreviewPosition([x, y], width, height, monitorIndex) {
        const workArea = this.previewWorkArea([x, y], width, height, monitorIndex);
        return [
            Math.round(Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - width))),
            Math.round(Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height))),
        ];
    }

    applyPreviewSize() {
        const actor = this.menu.actor;
        actor.set_size(-1, -1);
        if (!this.previewSize)
            return;
        if (!actor.visible)
            this.menu.box.show();
        const [minWidth, minHeight, width, height] = this.menu.box.get_preferred_size();
        const position = this.previewPosition ?? this.actor.get_transformed_position();
        const area = this.previewWorkArea(position, width, height);
        const [savedWidth, savedHeight] = this.previewSize.map(value => Math.round(value * global.ui_scale));
        actor.set_size(Math.min(area.width, Math.max(minWidth, savedWidth)),
            Math.min(area.height, Math.max(minHeight, savedHeight)));
    }

    addPreviewResizeHandle(preview, horizontal, vertical, cursor) {
        const handle = new St.Widget({
            reactive: true,
            x_expand: !horizontal,
            y_expand: !vertical,
        });
        const thickness = 7 * global.ui_scale;
        if (horizontal)
            handle.set_width(thickness);
        if (vertical)
            handle.set_height(thickness);
        handle.connect('enter-event', () => {
            if (!this.previewDrag && !this.previewResize)
                global.set_cursor(cursor);
            return Clutter.EVENT_PROPAGATE;
        });
        handle.connect('leave-event', () => {
            if (!this.previewResize)
                global.unset_cursor();
            return Clutter.EVENT_PROPAGATE;
        });
        const action = new Clutter.DragAction();
        action.connect('drag-begin', drag => {
            if (!this.selected || !this.menu.isOpen || this.previewDrag)
                return;
            const actor = this.menu.actor;
            const position = actor.get_position();
            const size = actor.get_size();
            this.previewResize = {
                horizontal, vertical, position, size, start: size, origin: position,
                press: drag.get_press_coords(), area: this.previewWorkArea(position, ...size),
                minimum: this.menu.box.get_preferred_size().slice(0, 2), passEvents: this.menu.passEvents,
            };
            this.menu.passEvents = true;
            global.set_cursor(cursor);
        });
        action.connect('drag-progress', drag => {
            this.resizePreview(...drag.get_motion_coords());
            return false;
        });
        action.connect('drag-end', (_drag, _handle, x, y) => {
            this.resizePreview(x, y);
            this.finishPreviewResize(true);
        });
        handle.add_action(action);
        preview.add_child(handle);
        const alignment = preview.layout_manager.get_child_meta(preview, handle);
        alignment.x_align = horizontal ? Clutter.BinAlignment.END : Clutter.BinAlignment.FILL;
        alignment.y_align = vertical ? Clutter.BinAlignment.START : Clutter.BinAlignment.FILL;
    }

    resizePreview(x, y) {
        const drag = this.previewResize;
        if (!drag)
            return;
        const [left, top] = drag.origin;
        const [width, height] = drag.start;
        const [px, py] = drag.press;
        const [minWidth, minHeight] = drag.minimum;
        const bottom = top + height;
        const newWidth = drag.horizontal ? Math.min(drag.area.x + drag.area.width - left,
            Math.max(minWidth, Math.round(width + x - px))) : width;
        const newHeight = drag.vertical ? Math.min(bottom - drag.area.y,
            Math.max(minHeight, Math.round(height + py - y))) : height;
        drag.position = [left, bottom - newHeight];
        drag.size = [newWidth, newHeight];
        this.menu.actor.set_size(...drag.size);
        this.menu.actor.set_position(...drag.position);
    }

    finishPreviewResize(save) {
        const drag = this.previewResize;
        if (!drag)
            return;
        this.previewResize = null;
        this.menu.passEvents = drag.passEvents;
        global.unset_cursor();
        if (save && drag.size.some((value, index) => value !== drag.start[index])) {
            this.previewSize = drag.size.map(value => value / global.ui_scale);
            this.previewPosition = drag.position;
            this.settings.setValue('preview-size', this.previewSize);
            this.settings.setValue('preview-position', this.previewPosition);
        }
    }

    addPreviewDragHandle(handle) {
        handle.reactive = true;
        const action = new Clutter.DragAction();
        action.connect('drag-begin', drag => {
            if (!this.selected || !this.menu.isOpen || this.previewResize)
                return;
            const [pressX, pressY] = drag.get_press_coords();
            const [x, y] = this.menu.actor.get_position();
            this.previewDrag = {
                dx: x - pressX,
                dy: y - pressY,
                passEvents: this.menu.passEvents,
                position: [x, y],
                start: [x, y],
            };
            // Let the drag action receive the mouse release even outside the popup.
            this.menu.passEvents = true;
            global.set_cursor(Cinnamon.Cursor.GRABBING);
        });
        action.connect('drag-progress', drag => {
            this.movePreviewDrag(...drag.get_motion_coords());
            return false;
        });
        action.connect('drag-end', (_drag, _handle, x, y) => {
            this.movePreviewDrag(x, y);
            this.finishPreviewDrag(true);
        });
        handle.add_action(action);
    }

    movePreviewDrag(x, y) {
        const drag = this.previewDrag;
        if (!drag)
            return;
        const actor = this.menu.actor;
        const index = Main.layoutManager.findMonitorIndexAt(x, y);
        drag.position = this.clampPreviewPosition([x + drag.dx, y + drag.dy],
            actor.get_width(), actor.get_height(), index);
        actor.set_position(...drag.position);
    }

    finishPreviewDrag(save) {
        const drag = this.previewDrag;
        if (!drag)
            return;
        this.previewDrag = null;
        this.menu.passEvents = drag.passEvents;
        global.unset_cursor();
        if (save && drag.position.some((value, index) => value !== drag.start[index])) {
            this.previewPosition = drag.position;
            this.settings.setValue('preview-position', drag.position);
        }
    }

    buildTopApps() {
        const box = new St.BoxLayout({ vertical: true, x_expand: true, style: 'spacing: 3px;' });
        this.topBox = box;
        this.addPreviewDragHandle(box);
        this.topHint = label('mint-monitor-footer', ' ');
        this.topHint.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        // The status shares the first slot without widening the preview.
        this.topHint.natural_width = 0;
        this.topHint.x_expand = true;
        this.topRows = Array.from({ length: 3 }, (_, index) => {
            const name = label('mint-monitor-top-name', ' ');
            name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            name.natural_width = 0;
            const value = label('mint-monitor-top-value', ' ');
            const actor = row(name, value);
            actor.set_style('spacing: 8px;');
            if (index === 0) {
                const firstRow = new St.Widget({ layout_manager: new Clutter.BinLayout() });
                actor.x_expand = true;
                firstRow.add_child(actor);
                firstRow.add_child(this.topHint);
                box.add_child(firstRow);
            } else {
                box.add_child(actor);
            }
            return { name, value };
        });

        const previewButton = iconName => new St.Button({
            can_focus: true,
            track_hover: true,
            style_class: 'mint-monitor-preview-button',
            child: new St.Icon({
                icon_name: iconName,
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 12,
            }),
        });
        this.pinButton = previewButton('xapp-pin-symbolic');
        this.pinTooltip = new Tooltips.Tooltip(this.pinButton);
        this.closeButton = previewButton('window-close-symbolic');
        this.closeButton.accessible_name = _('Close preview');
        this.closeTooltip = new Tooltips.Tooltip(this.closeButton, this.closeButton.accessible_name);
        this.closeButton.connect('clicked', () => {
            this.cancelPendingClick();
            this.menu.close(false);
        });
        this.setPinState(false);
        this.pinButton.connect('clicked', () => {
            if (this.pendingPin)
                return;
            this.pendingPin = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this.pendingPin = 0;
                this.togglePreviewPin();
                return GLib.SOURCE_REMOVE;
            });
        });
        const section = new St.BoxLayout({
            vertical: true,
            style: 'spacing: 7px; padding-bottom: 7px; border-bottom: 1px solid rgba(127, 127, 127, 0.35);',
        });
        const dragArea = new St.Widget();
        this.addPreviewDragHandle(dragArea);
        const toolbar = row(dragArea, this.pinButton);
        toolbar.set_style('spacing: 4px;');
        toolbar.add_child(this.closeButton);
        section.add_child(toolbar);
        section.add_child(box);
        return section;
    }

    showTopApps(id, apps, status) {
        this.topBox.accessible_name = APP_RANKINGS[id];
        this.topHint.text = apps.length ? ' ' : status;
        for (const [index, item] of this.topRows.entries()) {
            const app = apps[index];
            item.name.text = app?.name || ' ';
            if (!app) {
                item.value.text = ' ';
                continue;
            }
            if (id === 'ram')
                item.value.text = app.value < 1024 ** 3 ? decimal(app.value / 1024 ** 2, 0) + _(' MB') : memory(app.value);
            else if (id === 'cpu' || id === 'temp')
                item.value.text = decimal(app.value, 2) + '%';
            else
                item.value.text = speed(app.value);
        }
    }

    updateTopApps() {
        if (!this.menu.isOpen || !this.selected)
            return;

        const id = this.selected;
        const channels = this.cards.get(id).channels?.join(',') ?? '';
        const key = id + ':' + channels;
        if (this.topWorker?.key === key)
            return;
        this.stopTopApps();
        this.showTopApps(id, [], _('Measuring activity…'));

        try {
            const mode = id === 'temp' ? 'cpu' : id;
            const apps = {};
            const tracker = Cinnamon.WindowTracker.get_default();
            for (const actor of global.get_window_actors()) {
                const window = actor.meta_window;
                const name = tracker.get_window_app(window)?.get_name();
                const pid = window.get_pid();
                if (pid > 0 && name)
                    apps[pid] = name;
            }
            const process = Gio.Subprocess.new(['/usr/bin/python3', this.topAppsPath, mode, channels,
                JSON.stringify(apps)], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            const stream = new Gio.DataInputStream({ base_stream: process.get_stdout_pipe() });
            this.topWorker = { key, id, process, stream, cancellable: new Gio.Cancellable() };
            this.readTopApps(this.topWorker);
        } catch (error) {
            global.logError(error);
            this.showTopApps(id, [], _('Application data is unavailable'));
        }
    }

    readTopApps(worker) {
        worker.stream.read_line_async(GLib.PRIORITY_DEFAULT, worker.cancellable, (stream, result) => {
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (this.topWorker !== worker)
                    return;
                if (line === null) {
                    this.showTopApps(worker.id, [], _('Application data is unavailable'));
                    return;
                }
                const { apps, unavailable } = JSON.parse(line);
                this.showTopApps(worker.id, apps, unavailable ? _('Application data is unavailable') : _('No measured activity'));
                this.readTopApps(worker);
            } catch (error) {
                if (this.topWorker === worker) {
                    global.logError(error);
                    this.showTopApps(worker.id, [], _('Application data is unavailable'));
                    this.stopTopApps();
                }
            }
        });
    }

    stopTopApps() {
        const worker = this.topWorker;
        this.topWorker = null;
        if (worker) {
            worker.cancellable.cancel();
            worker.process.force_exit();
        }
    }

    statusColor(metric, reading) {
        if (!this['activity-colors'])
            return null;
        const threshold = this[metric.id + '-red'];
        const redAt = metric.directions ? threshold * 1e6 : threshold;
        return Metrics.activityColor(reading, redAt, metric.id === 'temp');
    }

    titleReading(card) {
        if (!card.metric.directions || card.current === null)
            return card.current;
        return card.channels.reduce((peak, index) => Math.max(peak, card.current[index]), 0);
    }

    chartPadding(card, expanded) {
        return global.ui_scale * (this['activity-colors'] && card.channels?.length ? (expanded ? 2 : 1.4) : 1);
    }

    redrawChart(chart, card, expanded = false) {
        if (!chart.mapped || !card) {
            chart.remove_transition('translation-x');
            return;
        }
        chart.queue_repaint();
        const time = card.samples.at(-1)?.time;
        const scrollWidth = Math.max(0, chart.width - 2 * this.chartPadding(card, expanded));
        const limit = this.pollInterval * 2;
        const scroll = Main.animations_enabled && scrollWidth > 0 && time !== undefined && limit > 0;
        if (!scroll && chart.translation_x === 0 && !chart.get_transition('translation-x'))
            return;

        // Anchor each repaint to the same clock so an existing point keeps its screen position.
        chart.remove_transition('translation-x');
        chart.save_easing_state();
        chart.set_easing_duration(0);
        const pixelsPerSecond = scrollWidth / this.historySeconds;
        const age = scroll ? Math.max(0, Math.min(limit, GLib.get_monotonic_time() / 1e6 - time)) : 0;
        chart.translation_x = scroll ? -pixelsPerSecond * age : 0;
        if (scroll && age < limit) {
            chart.set_easing_mode(Clutter.AnimationMode.LINEAR);
            chart.set_easing_duration(Math.ceil((limit - age) * 1000));
            chart.translation_x = -pixelsPerSecond * limit;
        }
        chart.restore_easing_state();
    }

    render() {
        for (const card of this.cards.values()) {
            const { metric, caption, value, chart, current, button, channels } = card;
            if (!button.visible)
                continue;
            const titleColor = this.statusColor(metric, this.titleReading(card));
            let captionMarkup = colorMarkup(metric.label, titleColor);
            let valueMarkup;
            let accessibleName;
            if (metric.directions) {
                const symbolMarkup = (index, color) => {
                    const { key, symbol } = metric.directions[index];
                    return colorMarkup(symbol, key === 'disk-write' ? null : color);
                };
                if (channels.length === 1) {
                    const index = channels[0];
                    const reading = current?.[index];
                    captionMarkup += ' ' + symbolMarkup(index, titleColor);
                    valueMarkup = colorMarkup(reading == null ? '—' : shortSpeed(reading), titleColor);
                } else {
                    valueMarkup = channels.map(index =>
                        symbolMarkup(index, this.statusColor(metric, current?.[index])))
                        .join('/');
                }
                accessibleName = [metric.title, ...this.directionReadings(card)].join(' · ');
            } else {
                const shown = current !== null ? formatValue(metric, current, true) : '—';
                valueMarkup = colorMarkup(shown, titleColor);
                accessibleName = metric.title + ' ' + (current !== null ? formatValue(metric, current) : '—');
            }
            if (card.accessibleName !== accessibleName) {
                card.accessibleName = accessibleName;
                button.accessible_name = accessibleName;
            }
            updateMarkup(caption, captionMarkup);
            updateMarkup(value, valueMarkup);
            this.redrawChart(chart, card);
        }
        if (this.menu.isOpen && this.selected)
            this.renderDetails();
    }

    directionReadings({ metric, channels, current }, showLineStyle = false) {
        return channels.map(index => {
            const { symbol, name } = metric.directions[index];
            const reading = current?.[index];
            const lineStyle = showLineStyle && index === 1 ? ' ' + _('(dashed)') : '';
            return symbol + ' ' + name + lineStyle + ' · ' + (reading == null ? '—' : speed(reading));
        });
    }

    renderDetails() {
        const card = this.cards.get(this.selected);
        const { metric, current, channels } = card;
        const titleColor = this.statusColor(metric, this.titleReading(card));
        updateMarkup(this.detailTitle, colorMarkup(metric.label, titleColor));
        const detailReading = metric.directions ? '' : current !== null ? formatValue(metric, current) : '—';
        updateMarkup(this.detailValue, colorMarkup(detailReading, titleColor));
        this.detailAxis.visible = metric.id === 'cpu' || metric.id === 'ram';

        let summaryLines = [];
        if (metric.id === 'ram' && this.snapshot.ram) {
            const { used, total, swapUsed, swapTotal } = this.snapshot.ram;
            summaryLines = [
                _('RAM  %s of %s').format(memory(used), memory(total)),
                swapTotal ? _('SWAP  %s of %s').format(memory(swapUsed), memory(swapTotal)) :
                    _('SWAP  disabled'),
            ];
        } else if (metric.id === 'temp') {
            summaryLines = [colorMarkup(this.snapshot.temperature?.label ?? _('CPU temperature sensor is unavailable'))];
        } else if (metric.directions) {
            const devices = [...(this.snapshot[metric.id]?.keys() ?? [])].join(', ');
            const readings = this.directionReadings(card, true).map((text, index) =>
                colorMarkup(text, this.statusColor(metric, current?.[channels[index]])));
            summaryLines = [...readings, colorMarkup(devices || ' ')];
        } else if (metric.id !== 'cpu') {
            summaryLines = [_('Waiting for data'), ' '];
        }
        this.detailSummary.set_height(summaryLines.length * this.detailSummaryLineHeight);
        this.detailSummary.visible = summaryLines.length > 0;
        updateMarkup(this.detailSummary, summaryLines.join('\n'));
        const gridPadding = this.chartPadding(card, true);
        if (gridPadding !== this.gridPadding) {
            this.gridPadding = gridPadding;
            this.detailGrid.queue_repaint();
        }
        this.redrawChart(this.detailChart, card, true);
    }

    paintGrid(area, expanded = true) {
        const [width, height] = area.get_surface_size();
        const scale = global.ui_scale;
        const pad = expanded ? this.gridPadding : scale;
        if (pad === undefined || width <= 0 || height <= 2 * pad)
            return;
        const context = area.get_context();
        try {
            const { red, green, blue } = area.get_theme_node().get_foreground_color();
            const gray = (red * 0.2126 + green * 0.7152 + blue * 0.0722) / 255;
            const lineWidth = Math.max(1, Math.round(scale / 2));
            const snap = position => Math.floor(position) + (lineWidth % 2) / 2;
            const divisions = expanded || height >= 12 * scale ? 4 : 2;
            const left = lineWidth / 2;
            const right = width - left;
            const top = snap(pad);
            const bottom = snap(height - pad);
            context.setSourceRGBA(gray, gray, gray, 0.17);
            context.setLineWidth(lineWidth);
            context.rectangle(left, top, right - left, bottom - top);
            for (let line = 1; line < divisions; line++) {
                const y = snap(pad + (height - 2 * pad) * line / divisions);
                context.moveTo(left, y);
                context.lineTo(right, y);
            }
            for (let line = 1; line < 4; line++) {
                const x = snap(width * line / 4);
                context.moveTo(x, top);
                context.lineTo(x, bottom);
            }
            context.stroke();
        } finally {
            context.$dispose();
        }
    }

    paint(area, card, expanded) {
        const { metric, samples, scaleMaximum, color, secondaryColor, channels, current } = card;
        const [width, height] = area.get_surface_size();
        if (width <= 0 || height <= 0)
            return;
        const context = area.get_context();
        const scale = global.ui_scale;
        const showMarkers = this['activity-colors'] && !!channels?.length;
        const pad = this.chartPadding(card, expanded);
        const bottom = height - pad;
        const end = samples.at(-1)?.time ?? 0;
        try {
            if (expanded && metric.id === 'cpu' && samples.length) {
                const foreground = area.get_theme_node().get_foreground_color();
                const foregroundColor = [foreground.red, foreground.green, foreground.blue].map(channel => channel / 255);
                const coreIds = samples.at(-1).cores?.keys() ?? [];
                this.paintCpuPreview(context, samples, coreIds, width, bottom, pad, scale, foregroundColor);
                return;
            }

            const markers = [];
            for (const channel of channels ?? [null]) {
                const dashed = channel === 1;
                const lineColor = dashed ? secondaryColor : color;
                const status = channel === null ? this.statusColor(metric, current) : null;
                const rgb = (status ?? [lineColor.red, lineColor.green, lineColor.blue]).map(component => component / 255);
                let segment = [];
                for (const point of samples) {
                    const value = channel === null ? point.value : point.value?.[channel];
                    if (value == null) {
                        this.drawSegment(context, segment, rgb, bottom, scale, expanded, pad, dashed);
                        segment = [];
                        continue;
                    }
                    const x = pad + (width - 2 * pad) * (1 - (end - point.time) / this.historySeconds);
                    const y = bottom - (bottom - pad) * Math.max(0, Math.min(value / scaleMaximum, 1));
                    segment.push([x, y]);
                }
                this.drawSegment(context, segment, rgb, bottom, scale, expanded, pad, dashed);
                if (showMarkers && segment.length) {
                    const status = this.statusColor(metric, current?.[channel]);
                    if (status)
                        markers.push({ point: segment.at(-1), color: status });
                }
            }

            // Offset coincident endpoints so both directions remain visible at idle.
            if (markers.length === 2 && Math.abs(markers[0].point[1] - markers[1].point[1]) < 2 * pad)
                markers[0].point[0] -= 2.2 * pad;
            for (const { point, color } of markers) {
                context.setSourceRGB(...color.map(component => component / 255));
                context.arc(...point, pad, 0, Math.PI * 2);
                context.fill();
            }
        } finally {
            context.$dispose();
        }
    }

    paintCpuPreview(context, samples, coreIds, width, bottom, pad, scale, totalColor) {
        const end = samples.at(-1).time;
        const xPerSecond = (width - 2 * pad) / this.historySeconds;
        const yPerPercent = (bottom - pad) / 100;
        context.setLineJoin(Cairo.LineJoin.ROUND);
        context.setLineCap(Cairo.LineCap.ROUND);

        const drawLine = (read, rgb, opacity) => {
            let connected = false;
            let singlePoint = null;
            let count = 0;
            for (const sample of samples) {
                const value = read(sample);
                if (value == null) {
                    connected = false;
                    continue;
                }

                const x = width - pad - (end - sample.time) * xPerSecond;
                const y = bottom - Math.max(0, Math.min(100, value)) * yPerPercent;
                if (connected)
                    context.lineTo(x, y);
                else
                    context.moveTo(x, y);
                connected = true;
                if (count === 0)
                    singlePoint = [x, y];
                count++;
            }
            if (!count)
                return;
            context.setSourceRGBA(...rgb, opacity);
            context.stroke();
            if (count === 1) {
                context.arc(...singlePoint, scale, 0, Math.PI * 2);
                context.fill();
            }
        };

        context.setLineWidth(0.9 * scale);
        for (const core of coreIds) {
            drawLine(sample => sample.cores?.get(core),
                CPU_CORE_COLORS[core % CPU_CORE_COLORS.length], 0.9);
        }

        context.setLineWidth(1.45 * scale);
        context.setLineCap(Cairo.LineCap.BUTT);
        context.setDash([3 * scale, 2 * scale], 0);
        drawLine(sample => sample.value, totalColor, 0.95);
    }

    drawSegment(context, points, rgb, bottom, scale, expanded, top, dashed) {
        if (!points.length)
            return;

        if (this.fill && !dashed && points.length > 1) {
            context.moveTo(points[0][0], bottom);
            for (const [x, y] of points)
                context.lineTo(x, y);
            context.lineTo(points.at(-1)[0], bottom);
            context.closePath();
            const gradient = new Cairo.LinearGradient(0, top, 0, bottom);
            gradient.addColorStopRGBA(0, ...rgb, 0.36);
            gradient.addColorStopRGBA(1, ...rgb, 0.04);
            context.setSource(gradient);
            context.fill();
        }

        context.setSourceRGB(...rgb);
        if (points.length === 1) {
            context.arc(...points[0], scale, 0, Math.PI * 2);
            context.fill();
            return;
        }
        context.setLineWidth((expanded ? 1.45 : 1.0) * scale);
        context.setLineJoin(Cairo.LineJoin.ROUND);
        context.setLineCap(dashed ? Cairo.LineCap.BUTT : Cairo.LineCap.ROUND);
        context.setDash(dashed ? [3 * scale, 2 * scale] : [], 0);
        context.moveTo(...points[0]);
        for (const point of points.slice(1))
            context.lineTo(...point);
        context.stroke();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MintMonitor(metadata, orientation, panelHeight, instanceId);
}
