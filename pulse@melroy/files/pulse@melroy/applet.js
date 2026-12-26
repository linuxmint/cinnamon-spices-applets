const Applet = imports.ui.applet;
const Main = imports.ui.main;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const { Clutter, Gio, GLib, Pango, St } = imports.gi;

const INFERENCE_SETTINGS_NAME = 'org.melroy.Pulse.InferenceSettings';
const CHART_NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const PANEL_TEXT_MARGIN = 4;
const COMPACT_POPUP_WIDTH = 700;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const PCIE_SPEEDS = [2.5, 5, 8, 16, 32, 64, 128];
const PANEL_GROUPS = [
    { label: 'CPU', symbol: 'cpu', metrics: { 'panel-cpu': 'cpu', 'panel-cpu-power': 'cpuPower' } },
    { label: 'GPU', symbol: 'gpu', metrics: { 'panel-gpu': 'gpu', 'panel-gpu-power': 'gpuPower' } },
    { label: 'RAM', symbol: 'memory', metrics: { 'panel-memory': 'memory' } },
    { label: 'Disk', symbol: 'disk', metrics: { 'panel-disk': 'disk' } },
    { label: 'Network', symbol: 'network', metrics: { 'panel-network': 'network' } },
    { id: 'inference', metrics: { 'panel-inference': 'inference' } },
];

const PANEL_WIDTH_SAMPLES = {
    cpu: '888%', cpuPower: '888\u202fW',
    gpu: '888%', gpuPower: '888\u202fW',
    disk: '↑888 ↓888\u202fMiB/s',
    network: '↓888 ↑888\u202fMb/s',
    memory: '888%', inference: '888.8\u202ft/s',
};

const POPUP_SETTINGS = [
    'popup-cpu', 'popup-gpu', 'popup-memory', 'popup-memory-pressure', 'popup-disks', 'popup-network',
    'popup-inference', 'popup-cooling', 'popup-pcie', 'popup-health', 'popup-latest-value',
];

function panelSymbol(kind) {
    const symbol = new St.DrawingArea({
        style_class: 'pulse-panel-symbol',
        y_align: Clutter.ActorAlign.CENTER,
    });
    symbol.connect('repaint', area => {
        const [width, height] = area.get_surface_size();
        const cr = area.get_context();
        const color = area.get_theme_node().get_foreground_color();
        cr.scale(width / 13, height / 13);
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
        cr.setLineWidth(1);
        if (kind === 'cpu') {
            cr.rectangle(3.5, 3.5, 6, 6);
            for (const pin of [4.5, 6.5, 8.5]) {
                cr.moveTo(pin, 1.5);
                cr.lineTo(pin, 3.5);
                cr.moveTo(pin, 9.5);
                cr.lineTo(pin, 11.5);
                cr.moveTo(1.5, pin);
                cr.lineTo(3.5, pin);
                cr.moveTo(9.5, pin);
                cr.lineTo(11.5, pin);
            }
        } else if (kind === 'disk') {
            cr.moveTo(2.5, 3.5);
            cr.curveTo(2.5, 1, 10.5, 1, 10.5, 3.5);
            cr.curveTo(10.5, 6, 2.5, 6, 2.5, 3.5);
            cr.lineTo(2.5, 9.5);
            cr.curveTo(2.5, 12, 10.5, 12, 10.5, 9.5);
            cr.lineTo(10.5, 3.5);
            cr.moveTo(2.5, 6.5);
            cr.curveTo(2.5, 9, 10.5, 9, 10.5, 6.5);
        } else if (kind === 'network') {
            cr.rectangle(4.5, 1.5, 4, 3);
            cr.rectangle(0.5, 8.5, 4, 3);
            cr.rectangle(8.5, 8.5, 4, 3);
            cr.moveTo(6.5, 4.5);
            cr.lineTo(6.5, 6.5);
            cr.moveTo(2.5, 8.5);
            cr.lineTo(2.5, 6.5);
            cr.lineTo(10.5, 6.5);
            cr.lineTo(10.5, 8.5);
        } else if (kind === 'memory') {
            cr.rectangle(1.5, 3.5, 10, 5);
            for (const pin of [3.5, 5.5, 7.5, 9.5]) {
                cr.moveTo(pin, 8.5);
                cr.lineTo(pin, 10.5);
            }
            cr.moveTo(4, 6);
            cr.lineTo(9, 6);
        } else {
            cr.rectangle(2.5, 3.5, 9, 6);
            cr.moveTo(1.5, 2.5);
            cr.lineTo(1.5, 10.5);
            cr.moveTo(8, 6.5);
            cr.arc(6.5, 6.5, 1.5, 0, 2 * Math.PI);
            cr.moveTo(9.5, 6.5);
            cr.lineTo(10.5, 6.5);
        }
        cr.stroke();
        cr.$dispose();
    });
    return symbol;
}

function measure(value, unit, decimals = 0) {
    return Number.isFinite(value)
        ? `${value.toFixed(decimals)} ${unit}` : null;
}

function panelMeasure(value, unit, decimals, width) {
    if (!Number.isFinite(value))
        return null;
    const digits = value.toFixed(decimals).padStart(width, '\u2007');
    const separator = !unit || unit === '%' ? '' : '\u202f';
    return `${digits}${separator}${unit}`;
}

function panelInferenceRate(tokens) {
    if (!Number.isFinite(tokens))
        return null;
    if (tokens < 999.95)
        return panelMeasure(tokens, 't/s', 1, 5);
    if (tokens < 999500) {
        const rate = tokens / 1000;
        return panelMeasure(rate, 'kt/s', rate < 99.95 ? 1 : 0, 0);
    }
    const rate = tokens / 1000000;
    return panelMeasure(rate, 'Mt/s', rate < 9.95 ? 1 : 0, 0);
}

function panelTransfer(first, second, arrows, units, factor) {
    if (!Number.isFinite(first) || !Number.isFinite(second))
        return null;
    let unit = 0;
    let peak = Math.max(first, second);
    let scale = 1;
    // Switch both directions together before an integer would need a fourth digit.
    while (peak >= 999.5 && unit < units.length - 1) {
        peak /= factor;
        scale *= factor;
        unit++;
    }
    const format = value => {
        if (unit > 0 && value > 0 && value / scale < 0.05)
            return '<0.1';
        const scaled = value / scale;
        return scaled.toFixed(scaled < 9.95 ? 1 : 0);
    };
    return `${arrows[0]}${format(first)} ${arrows[1]}${format(second)}\u202f${units[unit]}`;
}

function chartCeiling(history, current, minimum) {
    const peak = Math.max(0, ...history.filter(Number.isFinite));
    const needed = Math.max(minimum, peak * 1.15);
    if (current && peak <= current && needed > current * 0.4)
        return current;

    const magnitude = 10 ** Math.floor(Math.log10(needed));
    return [1, 2, 5, 10].map(step => step * magnitude).find(step => step >= needed);
}

function difference(current, previous) {
    return Number.isFinite(current) && Number.isFinite(previous) && current >= previous
        ? current - previous : null;
}

function directionalReading(value, arrow, action, unit) {
    const reading = measure(value, unit, 1);
    return reading && { text: `${arrow} ${reading}`, accessibleName: `${action} ${reading}` };
}

function chartReading(value, unit, decimals = null) {
    const number = decimals === null ? CHART_NUMBER.format(value) : value.toFixed(decimals);
    return unit === '%' ? `${number}%` : `${number} ${unit}`;
}

function pcieLink(speed, width) {
    if (!Number.isFinite(speed) || !Number.isFinite(width))
        return null;
    const generation = PCIE_SPEEDS.indexOf(speed) + 1;
    return generation ? `Gen ${generation} ×${width}` : `${speed} GT/s ×${width}`;
}

function demoSnapshot(time, elapsed) {
    // Eight six-second phases exercise idle, transfers, and inference without
    // locking every metric to the same waveform.
    const phase = (elapsed / 6) % 8;
    const index = Math.floor(phase);
    // Hold each exact reading for two seconds before blending to the next phase.
    const fraction = Math.max(0, (phase - index - 1 / 3) * 1.5);
    const blend = fraction * fraction * (3 - 2 * fraction);
    const reading = (...values) => values[index] + (values[(index + 1) % values.length] - values[index]) * blend;
    const throughput = reading(0, 0, 0, 418.6, 1480, 82, 0, 0);
    return {
        time,
        cpu: {
            name: 'AMD Ryzen Threadripper 7960X 24-Cores',
            busy: reading(1, 38, 89, 46, 22, 68, 11, 3),
            watts: reading(77, 99, 275, 101, 109, 217, 96, 81),
            temperature: reading(38, 51, 72, 67, 55, 66, 49, 41),
        },
        gpus: [{
            id: 'demo-gpu', name: 'AMD Radeon RX 7900 XTX',
            busy: reading(2, 4, 25, 72, 96, 63, 12, 3),
            watts: reading(39, 43, 107, 235, 339, 206, 63, 40),
            vram: reading(2.1, 2.8, 8.3, 19.8, 22.1, 18.7, 8.2, 2.9),
            hotspot: reading(47, 49, 62, 78, 101, 83, 60, 49),
        }],
        disks: [
            { id: 'demo1', name: 'Crucial T705',
                readRate: reading(0, 14, 1820, 11840, 33, 210, 4, 0),
                writeRate: reading(0, 760, 115, 82, 4, 9840, 28, 0),
                busy: reading(0, 38, 75, 96, 7, 58, 9, 0),
                temperature: reading(35, 38, 48, 57, 48, 52, 43, 36) },
            { id: 'demo2', name: 'Crucial T500',
                readRate: reading(0, 122, 940, 12, 4, 720, 48, 0),
                writeRate: reading(0, 9, 482, 24, 0, 640, 176, 0),
                busy: reading(0, 16, 68, 8, 1, 79, 24, 0),
                temperature: reading(32, 34, 41, 43, 38, 49, 40, 35) },
        ],
        network: [
            { id: 'demo-ethernet', name: 'Ethernet', status: 'up', speed_mbps: 10000,
                receiveRate: reading(0.1, 9480, 350, 8, 1.2, 26, 142, 0.2),
                transmitRate: reading(0, 32, 14, 6, 0.8, 8620, 65, 0.1),
                rx_dropped: 1284 + Math.floor(elapsed / 12), tx_dropped: 0, rx_errors: 12, tx_errors: 0 },
        ],
        memory: {
            total: 128 * GIB, available: reading(119, 101, 81, 49, 33, 25, 72, 105) * GIB,
            swap_used: reading(0, 0, 0.2, 1.4, 2.8, 3.4, 1.1, 0.1) * GIB,
            zram_used: reading(0, 0, 58, 420, 890, 1120, 330, 29) * MIB,
            pressure: reading(0, 0, 0.08, 0.6, 2.8, 5.4, 0.3, 0),
            io_pressure: reading(0, 0.2, 1.2, 4.6, 0.1, 2.3, 0.5, 0),
            ecc_corrected: 0, ecc_uncorrected: 0,
        },
        diagnostics: {
            cooling: [
                { id: 'cpu-chiplet', name: 'Hottest CPU chiplet',
                    value: reading(33, 43, 67, 62, 51, 62, 46, 36), unit: '°C' },
                { id: 'gpu-memory', name: 'Radeon memory',
                    value: reading(44, 46, 53, 65, 78, 72, 58, 47), unit: '°C' },
                { id: 'gpu-fan', name: 'Radeon fan',
                    value: reading(0, 0, 600, 1230, 1910, 1570, 780, 0), unit: 'RPM' },
            ],
            pcie: [
                { id: 'demo-gpu', name: 'AMD Radeon RX 7900 XTX', speed_gt: 16, width: 16,
                    max_speed_gt: 16, max_width: 16 },
                { id: 'demo1', name: 'Crucial T705', speed_gt: 32, width: 4, max_speed_gt: 32, max_width: 4 },
                { id: 'demo2', name: 'Crucial T500', speed_gt: 16, width: 4, max_speed_gt: 16, max_width: 4 },
            ],
        },
        inference: [{ id: 'demo', engine: 'Inference', status: 'online',
            active: throughput >= 0.1 ? 1 : 0, throughput }],
    };
}

class ReadingRow extends PopupMenu.PopupBaseMenuItem {
    constructor() {
        super({ reactive: false });
        this.actor.remove_style_class_name('popup-menu-item');
        this.actor.add_style_class_name('pulse-reading-row');

        const layout = new St.BoxLayout({ style_class: 'pulse-reading-layout', x_expand: true });
        const text = new St.BoxLayout({ vertical: true, x_expand: true });
        this.title = new St.Label({ style_class: 'pulse-reading-title' });
        this.title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.details = new St.Label({ style_class: 'pulse-reading-details' });
        this.details.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        const heading = new St.BoxLayout({ style_class: 'pulse-reading-heading' });
        this.qualifier = new St.Label({ style_class: 'pulse-reading-details', x_expand: true });
        this.qualifier.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        heading.add_child(this.title);
        heading.add_child(this.qualifier);
        text.add_child(heading);
        text.add_child(this.details);

        this.metrics = new St.BoxLayout({ vertical: true });
        this.firstMetricLine = new St.BoxLayout();
        this.secondMetricLine = new St.BoxLayout({ visible: false });
        this.metrics.add_child(this.firstMetricLine);
        this.metrics.add_child(this.secondMetricLine);
        this.compact = false;
        this.values = Array.from({ length: 4 }, (_, column) => {
            const value = new St.Label({
                style_class: `pulse-metric-value pulse-metric-column-${column + 1}`,
                x_expand: true,
            });
            value.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            this.firstMetricLine.add_child(value);
            return value;
        });
        text.add_child(this.metrics);
        layout.add_child(text);

        this.chartBox = new St.BoxLayout({
            vertical: true,
            style_class: 'pulse-chart-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.scale = new St.Label({
            style_class: 'pulse-chart-scale',
            x_align: Clutter.ActorAlign.END,
        });
        const plot = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            style_class: 'pulse-chart-plot',
        });
        this.chart = new St.DrawingArea({
            style_class: 'pulse-chart',
            x_expand: true,
            y_expand: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.FILL,
        });
        this.chart.connect('repaint', area => this.drawChart(area));
        this.latest = new St.Label({
            style_class: 'pulse-chart-latest',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
            translation_y: -9 * global.ui_scale,
        });
        plot.add_child(this.chart);
        plot.add_child(this.latest);
        this.chartBox.add_child(this.scale);
        this.chartBox.add_child(plot);
        layout.add_child(this.chartBox);
        this.addActor(layout, { expand: true, span: -1 });
    }

    update({ title, qualifier, details, readings, history, historyLength, chart }, showLatest, compact) {
        if (this.compact !== compact) {
            this.compact = compact;
            const source = compact ? this.firstMetricLine : this.secondMetricLine;
            const target = compact ? this.secondMetricLine : this.firstMetricLine;
            for (const value of this.values.slice(2)) {
                source.remove_child(value);
                target.add_child(value);
            }
        }
        this.secondMetricLine.visible = compact && Boolean(readings?.slice(2).some(Boolean));
        this.title.set_text(title);
        this.qualifier.set_text(qualifier ?? '');
        this.qualifier.visible = Boolean(qualifier);
        this.details.set_text(details || '');
        this.details.visible = Boolean(details);
        this.metrics.visible = Boolean(readings?.some(Boolean));
        this.values.forEach((value, index) => {
            const reading = readings?.[index];
            value.set_text(reading?.text ?? reading ?? '');
            value.set_accessible_name(reading?.accessibleName ?? null);
        });
        this.history = history;
        this.historyLength = historyLength;
        const hasHistory = Boolean(history?.some(Number.isFinite));
        this.latest.visible = false;
        this.chartBox.visible = Boolean(chart);
        this.chart.get_parent().visible = hasHistory;
        this.scale.visible = hasHistory;
        if (!hasHistory)
            return;

        this.ceiling = chart.adaptive
            ? chartCeiling(history, this.ceiling, chart.ceiling)
            : chart.ceiling;
        const unit = chart.kind === 'inference' ? 't/s' : chart.unit;
        const range = `Range 0–${chartReading(this.ceiling, unit)}`;
        this.scale.set_text(range);
        this.scale.set_accessible_name(`${chart.label}. ${range}`);
        this.chart.set_style_class_name(`pulse-chart pulse-chart-${chart.kind}`);

        const latest = history.at(-1);
        this.latest.visible = showLatest && Number.isFinite(latest);
        if (this.latest.visible) {
            const decimals = chart.kind === 'pressure' ? 2 : unit === '%' ? 0 : 1;
            this.latest.set_text(chartReading(latest, unit, decimals));
            // Keep the label away from the endpoint without flipping sides near the middle.
            const ratio = latest / this.ceiling;
            if (ratio > 0.6)
                this.latest.translation_y = 9 * global.ui_scale;
            else if (ratio < 0.4)
                this.latest.translation_y = -9 * global.ui_scale;
        }
        this.chart.queue_repaint();
    }

    drawChart(area) {
        const [width, height] = area.get_surface_size();
        const cr = area.get_context();
        const color = area.get_theme_node().get_foreground_color();
        const rgb = [color.red / 255, color.green / 255, color.blue / 255];
        const bottom = height - 3;
        const stride = (width - 6) / (this.historyLength - 1);

        cr.setSourceRGBA(...rgb, 0.18);
        cr.setLineWidth(1);
        for (const fraction of [0, 0.5, 1]) {
            const y = bottom - fraction * (height - 6);
            cr.moveTo(3, y);
            cr.lineTo(width - 3, y);
        }
        cr.stroke();

        const segments = [[]];
        const values = this.history ?? [];
        values.forEach((value, index) => {
            if (!Number.isFinite(value)) {
                if (segments.at(-1).length)
                    segments.push([]);
                return;
            }
            const x = width - 3 - (values.length - 1 - index) * stride;
            const y = bottom - Math.min(1, Math.max(0, value / this.ceiling)) * (height - 6);
            segments.at(-1).push([x, y]);
        });
        for (const points of segments.filter(segment => segment.length)) {
            const [first, ...rest] = points;
            const last = points.at(-1);
            cr.moveTo(first[0], bottom);
            for (const point of points)
                cr.lineTo(...point);
            cr.lineTo(last[0], bottom);
            cr.closePath();
            cr.setSourceRGBA(...rgb, 0.15);
            cr.fill();

            cr.moveTo(...first);
            for (const point of rest)
                cr.lineTo(...point);
            cr.setSourceRGBA(...rgb, 0.82);
            cr.setLineWidth(1.5 * global.ui_scale);
            cr.stroke();
        }
        const latest = segments.at(-1).at(-1);
        if (latest) {
            cr.arc(...latest, 2, 0, 2 * Math.PI);
            cr.setSourceRGBA(...rgb, 1);
            cr.fill();
        }
        cr.$dispose();
    }
}

class Pulse extends Applet.TextIconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.set_applet_tooltip('Pulse');
        this.panelContent = new St.BoxLayout();
        this.panelContent.set_style('spacing: 4px;');
        this.panelStatus = new St.Label({ style_class: 'applet-label' });
        this.panelContent.add_child(this.panelStatus);
        this.panelGroups = PANEL_GROUPS.map(({ label, symbol, id = symbol, metrics }) => {
            const box = new St.BoxLayout();
            box.set_style('spacing: 2px;');
            const value = new St.Label({ style_class: 'applet-label' });
            if (symbol)
                box.add_child(panelSymbol(symbol));
            box.add_child(value);
            this.panelContent.add_child(box);
            value.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            return { id, box, label, value, metrics, widthKey: null };
        });
        this._layoutBin.set_child(this.panelContent);
        this.actor.set_label_actor(this.panelContent);

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        const container = new PopupMenu.PopupMenuSection();
        const scroll = new St.ScrollView({
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            reactive: true,
        });
        scroll.add_actor(container.box);
        scroll._delegate = container;
        container.actor = scroll;
        const scrollbar = scroll.get_vscroll_bar();
        scrollbar.connect('scroll-start', () => { this.menu.passEvents = true; });
        scrollbar.connect('scroll-stop', () => { this.menu.passEvents = false; });
        this.menu.addMenuItem(container);

        this.section = new PopupMenu.PopupMenuSection();
        container.addMenuItem(this.section);
        this.diagnosticsMenu = new PopupMenu.PopupSubMenuMenuItem('Hardware details');
        // Let the outer scroll view handle the wheel over the expanded submenu.
        this.diagnosticsMenu.menu.actor.set_mouse_scrolling(false);
        container.addMenuItem(this.diagnosticsMenu);
        this.diagnosticsMenu.actor.hide();
        this.rows = new Map();
        this.diagnosticRows = new Map();
        this.history = new Map();
        this.updateRows([{ id: 'status', title: 'Collecting readings…' }]);
        this.previous = null;
        this.process = null;
        this.collector = GLib.build_filenamev([metadata.path, 'collect.py']);
        this.iconPath = GLib.build_filenamev([metadata.path, 'icon.png']);
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.demoStarted = null;
        this.availablePanelMetrics = new Set();
        this.settings.bind('demo', 'demo', () => {
            this.demoStarted = null;
            this.availablePanelMetrics.clear();
            this.reset();
        });
        const oldPort = this.settings.getValue('inference-port');
        if (oldPort > 0) {
            this.settings.setValue('manual-port', oldPort);
            this.settings.setValue('inference-mode', 'manual');
            this.settings.setValue('inference-port', 0);
        }
        this.settings.bind('inference-mode', 'inferenceMode', () => this.reset());
        this.settings.bind('manual-port', 'manualPort', () => this.reset());
        this.settings.bind('refresh-interval', 'refreshInterval', () => this.changeInterval());
        this.settings.bind('history-window', 'historyWindow');
        this.panelReadings = {};
        this.settings.bind('panel-icon', 'showPanelIcon', () => this.updatePanelIcon());
        for (const { metrics } of PANEL_GROUPS) {
            for (const key of Object.keys(metrics))
                this.settings.bind(key, key, () => {
                    this.updatePanelLabel();
                    if (key === 'panel-inference')
                        this.syncInference();
                    else if (this.timer && this[key] && this.process?.categories !== this.hardwareCategories())
                        this.sample();
                });
        }
        for (const key of POPUP_SETTINGS)
            this.settings.bind(key, key, () => this.sample());
        this.settings.bind('panel-reading-order', 'panelReadingOrder', () => this.updatePanelOrder());
        this.updatePanelOrder();
        this.updatePanelIcon();
    }

    on_applet_added_to_panel() {
        this.inferenceWatch = Gio.bus_watch_name(Gio.BusType.SESSION, INFERENCE_SETTINGS_NAME,
            Gio.BusNameWatcherFlags.NONE,
            () => this.syncInference(true),
            () => this.syncInference(false));
        this.sample();
        this.startTimer();
    }

    startTimer() {
        this.timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this.refreshInterval, () => {
            this.sample();
            return GLib.SOURCE_CONTINUE;
        });
    }

    changeInterval() {
        if (!this.timer)
            return;
        GLib.source_remove(this.timer);
        this.previous = null;
        this.history.clear();
        this.sample();
        this.startTimer();
    }

    on_applet_clicked() {
        if (!this.menu.isOpen && this.pendingPopup)
            this.renderPopup(this.pendingPopup);
        this.menu.toggle();
    }

    on_orientation_changed(orientation) {
        this.menu?.setOrientation(orientation);
    }

    on_applet_removed_from_panel() {
        if (this.inferenceWatch)
            Gio.bus_unwatch_name(this.inferenceWatch);
        this.stopSample();
        if (this.timer)
            GLib.source_remove(this.timer);
        this.timer = 0;
        this.settings.finalize();
        this.menu.destroy();
    }

    stopSample() {
        const collector = this.process;
        this.process = null;
        if (!collector)
            return;
        if (collector.timeout)
            GLib.source_remove(collector.timeout);
        collector.cancel.cancel();
        collector.child.force_exit();
    }

    startCollector() {
        const port = this.inferenceMode === 'off' ? -1
            : this.inferenceMode === 'manual' ? this.manualPort : 0;
        const child = Gio.Subprocess.new(
            ['/usr/bin/python3', '-B', this.collector, String(port), '--publish', '--stream'],
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
        );
        this.process = {
            child,
            input: child.get_stdin_pipe(),
            output: new Gio.DataInputStream({ base_stream: child.get_stdout_pipe() }),
            cancel: new Gio.Cancellable(),
            timeout: 0,
        };
        return this.process;
    }

    collectorFailed(collector) {
        if (this.process !== collector)
            return;
        this.stopSample();
        this.unavailable();
    }

    reset() {
        this.stopSample();
        this.previous = null;
        this.history.clear();
        if (this.timer)
            this.sample();
    }

    wantsInference() {
        return this.inferenceMode !== 'off' && Boolean(this['panel-inference']
            || this['popup-inference'] || this.inferenceSettingsOpen);
    }

    syncInference(settingsOpen = this.inferenceSettingsOpen) {
        this.inferenceSettingsOpen = settingsOpen;
        if (this.timer && !this.demo && this.process?.inference !== this.wantsInference())
            this.sample();
    }

    hardwareCategories() {
        const enabled = {
            cpu: this['panel-cpu'] || this['panel-cpu-power'] || this['popup-cpu'],
            gpu: this['panel-gpu'] || this['panel-gpu-power'] || this['popup-gpu'],
            disks: this['panel-disk'] || this['popup-disks'],
            temperatures: this['popup-disks'],
            network: this['panel-network'] || this['popup-network'],
            memory: this['panel-memory'] || this['popup-memory'],
            pressure: this['popup-memory-pressure'],
            health: this['popup-health'],
            cooling: this['popup-cooling'],
            pcie: this['popup-pcie'],
        };
        return Object.keys(enabled).filter(key => enabled[key]).join(' ');
    }

    sample() {
        if (this.demo) {
            const now = GLib.get_monotonic_time() / 1000000;
            this.demoStarted ??= now;
            const sample = demoSnapshot(now, now - this.demoStarted);
            if (this.inferenceMode === 'off')
                sample.inference = [];
            this.present(sample);
            return;
        }
        if (this.process?.timeout)
            return;

        let collector;
        try {
            collector = this.process ?? this.startCollector();
        } catch {
            this.unavailable();
            return;
        }

        collector.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1800, () => {
            collector.timeout = 0;
            this.collectorFailed(collector);
            return GLib.SOURCE_REMOVE;
        });
        collector.categories = this.hardwareCategories();
        collector.inference = this.wantsInference();
        const command = collector.inference ? 'sample' : 'hardware';
        const request = new GLib.Bytes(imports.byteArray.fromString(`${command} ${collector.categories}\n`));
        collector.input.write_bytes_async(request, GLib.PRIORITY_DEFAULT, collector.cancel, (input, result) => {
            try {
                const written = input.write_bytes_finish(result);
                if (this.process !== collector)
                    return;
                if (written !== request.get_size())
                    throw new Error('Incomplete collector request');
                collector.output.read_line_async(GLib.PRIORITY_DEFAULT, collector.cancel, (output, reply) => {
                    try {
                        const [line] = output.read_line_finish_utf8(reply);
                        if (this.process !== collector)
                            return;
                        const snapshot = JSON.parse(line);
                        if (!Number.isFinite(snapshot?.time))
                            throw new Error('Invalid collector snapshot');
                        GLib.source_remove(collector.timeout);
                        collector.timeout = 0;
                        this.present(snapshot);
                        // Settings can change while the collector is answering.
                        if (collector.categories !== this.hardwareCategories() || collector.inference !== this.wantsInference())
                            this.sample();
                    } catch {
                        this.collectorFailed(collector);
                    }
                });
            } catch {
                this.collectorFailed(collector);
            }
        });
    }

    updatePanelIcon() {
        if (this.showPanelIcon)
            this.set_applet_icon_path(this.iconPath);
        else
            this.hide_applet_icon();
        this._applet_icon_box.visible = this.showPanelIcon;
        if (this.showPanelIcon)
            this.actor.add_style_class_name('pulse-panel');
        else
            this.actor.remove_style_class_name('pulse-panel');
        this.set_show_label_in_vertical_panels(!this.showPanelIcon);
        this.updatePanelLabel();
    }

    updatePanelOrder() {
        const order = new Set(this.panelReadingOrder.map(row => row?.group));
        for (const { symbol, id = symbol } of PANEL_GROUPS)
            order.add(id);
        const groups = new Map(this.panelGroups.map(group => [group.id, group]));
        // Keep the status label first and append any groups missing from saved settings.
        this.panelGroups = Array.from(order, id => groups.get(id)).filter(Boolean);
        this.panelGroups.forEach(({ box }, index) => {
            this.panelContent.set_child_at_index(box, index + 1);
        });
        this.updatePanelLabel();
    }

    updatePanelLabel() {
        const labels = this.demo ? ['Demo'] : [];
        for (const [metric, reading] of Object.entries(this.panelReadings)) {
            if (reading)
                this.availablePanelMetrics.add(metric);
        }

        for (const group of this.panelGroups) {
            const { box, label, value, metrics } = group;
            const visible = Object.entries(metrics)
                .filter(([key, metric]) => this[key] && this.availablePanelMetrics.has(metric)
                    && (metric !== 'inference' || (this.inferenceMode !== 'off' && this.panelReadings.inference)))
                .map(([, metric]) => metric);
            box.visible = visible.length > 0;
            if (!visible.length)
                continue;

            const node = value.get_theme_node();
            const sample = visible.map(metric => PANEL_WIDTH_SAMPLES[metric]).join(' ');
            const widthKey = `${node.get_font().to_string()}:${global.ui_scale}:${sample}`;
            if (group.widthKey !== widthKey) {
                // Measure a numeric reference off-screen. Updating the live label
                // for this could reuse a preferred width cached for another value.
                const layout = value.clutter_text.get_layout().copy();
                layout.set_width(-1);
                layout.set_text(sample, -1);
                // An exact glyph advance can still clip the leading digit in St.
                value.set_width(Math.ceil(layout.get_pixel_size()[0] + node.get_horizontal_padding())
                    + PANEL_TEXT_MARGIN);
                group.widthKey = widthKey;
            }
            const values = visible.map(metric => this.panelReadings[metric] ?? '—');
            const text = values.join(' ');
            if (value.text !== text)
                value.set_text(text);
            labels.push([label, ...values].filter(Boolean).join(' '));
        }

        // A text-only applet needs a visible click target even with no readings.
        const status = this.demo ? 'Demo' : !labels.length && !this.showPanelIcon ? 'Pulse' : '';
        if (this.panelStatus.text !== status)
            this.panelStatus.set_text(status);
        this.panelStatus.visible = Boolean(status);
        const description = labels.join(' ') || status;
        if (description === this.panelDescription)
            return;
        this.panelDescription = description;
        this.set_applet_label(description);
        this.panelContent.set_accessible_name(description);
        this.set_applet_tooltip(description
            ? `Pulse\n${description.replaceAll('\u2007', '')}`
            : 'Pulse');
    }

    unavailable() {
        this.previous = null;
        this.history.clear();
        this.panelReadings = {};
        this.updatePanelLabel();
        this.updateRows([{ id: 'status', title: 'Telemetry unavailable' }]);
    }

    present(sample) {
        const previous = this.previous;
        const elapsed = previous ? sample.time - previous.time : 0;
        const rate = (current, before, scale = 1) => {
            const delta = difference(current, before);
            return elapsed > 0 && delta !== null ? delta / elapsed / scale : null;
        };
        const { cpu, gpus, disks, inference, memory } = sample;
        const total = difference(cpu.total, previous?.cpu.total);
        const idle = difference(cpu.idle, previous?.cpu.idle);
        const cpuBusy = cpu.busy ?? (total > 0 && idle !== null && idle <= total
            ? 100 * (1 - idle / total) : null);

        const oldServers = new Map(previous?.inference.map(server => [server.id, server]));
        const servers = inference.map(server => {
            const previousServer = oldServers.get(server.id);
            const old = previousServer?.telemetry_id === server.telemetry_id ? previousServer : null;
            const generatedRate = old?.engine === server.engine
                ? rate(server.generated, old.generated) : null;
            const slotRates = Object.entries(server.slots ?? {})
                .map(([id, count]) => rate(count, old?.slots?.[id]))
                .filter(Number.isFinite);
            const slotRate = slotRates.reduce((total, value) => total + value, 0);
            const tokens = slotRates.length ? slotRate
                : generatedRate ?? (server.active > 0 ? server.throughput : null);
            return { ...server, tokens };
        });
        const throughputs = servers.filter(server => server.status === 'online')
            .map(server => server.tokens ?? (server.active === 0 ? 0 : null))
            .filter(Number.isFinite);
        const tokens = throughputs.length ? throughputs.reduce((total, value) => total + value, 0) : null;
        const cpuLabel = panelMeasure(cpuBusy, '%', 0, 3);
        const gpuBusy = panelMeasure(gpus[0]?.busy, '%', 0, 3);
        const gpuPower = panelMeasure(gpus[0]?.watts, 'W', 0, 3);
        const cpuPower = panelMeasure(cpu.watts, 'W', 0, 3);
        this.panelReadings = {
            cpu: cpuLabel,
            cpuPower: cpuPower,
            gpu: gpuBusy,
            gpuPower: gpuPower,
            inference: panelInferenceRate(tokens),
        };

        const rows = [];
        const historyLength = Math.floor(this.historyWindow / this.refreshInterval) + 1;
        const add = (id, title, formatReadings, trend, chart, { status, qualifier, model } = {}) => {
            const history = this.history.get(id) ?? [];
            history.push(Number.isFinite(trend) ? trend : null);
            if (history.length > historyLength)
                history.splice(0, history.length - historyLength);
            this.history.set(id, history);
            rows.push({ id, title, qualifier, formatReadings, status, model, history, historyLength, chart });
        };
        if (this.demo)
            rows.push({ id: 'demo', title: 'Demo mode', details: 'Simulated readings' });
        if (this['popup-cpu']) {
            add('cpu', 'CPU', () => [measure(cpuBusy, '%'), measure(cpu.watts, 'W'),
                measure(cpu.temperature, '°C', 1)], cpuBusy,
            { kind: 'cpu', label: 'Load', ceiling: 100, unit: '%' }, { qualifier: cpu.name });
        }
        if (this['popup-gpu']) {
            for (const gpu of gpus) {
                add(gpu.id, 'GPU', () => [measure(gpu.busy, '%'), measure(gpu.watts, 'W'),
                    measure(gpu.hotspot, '°C hot') ?? measure(gpu.temperature, '°C'),
                    measure(gpu.vram, 'GiB VRAM', 1)], gpu.busy,
                { kind: 'gpu', label: 'Load', ceiling: 100, unit: '%' }, { qualifier: gpu.name });
            }
            if (!gpus.length)
                rows.push({ id: 'gpu', title: 'GPU', details: 'Telemetry unavailable' });
        }

        this.appendMemory(memory, add);

        const oldDisks = new Map(previous?.disks.map(disk => [disk.id, disk]));
        let totalRead = null;
        let totalWrite = null;
        for (const disk of disks) {
            const old = oldDisks.get(disk.id);
            const read = disk.readRate ?? rate(disk.read, old?.read, 1024 ** 2);
            const write = disk.writeRate ?? rate(disk.written, old?.written, 1024 ** 2);
            if (read !== null && write !== null) {
                totalRead = (totalRead ?? 0) + read;
                totalWrite = (totalWrite ?? 0) + write;
            }
            const busy = disk.busy ?? rate(disk.busy_ms, old?.busy_ms, 10);
            const utilisation = busy === null ? null : Math.min(busy, 100);
            const throughput = read !== null && write !== null ? read + write : null;
            if (this['popup-disks']) {
                add(disk.id, 'Disk', () => [
                    directionalReading(read, '↑', 'Read', 'MiB/s'),
                    directionalReading(write, '↓', 'Write', 'MiB/s'),
                    measure(utilisation, '% busy'),
                    measure(disk.temperature, '°C')], throughput,
                { kind: 'disk', label: 'Read + write', ceiling: 10, unit: 'MiB/s', adaptive: true },
                { qualifier: disk.name });
            }
        }
        if (this['popup-disks'] && !disks.length)
            rows.push({ id: 'disks', title: 'Disks', details: 'Telemetry unavailable' });

        this.appendNetwork(sample.network ?? [], previous?.network ?? [], rate, add);

        if (this['popup-inference'] && this.inferenceMode !== 'off') {
            const onlineServers = servers.filter(server => server.status === 'online');
            for (const server of onlineServers) {
                const status = server.active === 0 ? 'Idle'
                    : server.active > 0 ? 'Processing' : 'Connected';
                add(`inference-${server.id}`, server.engine, () => [server.tokens > 0 ? measure(server.tokens, 'tok/s', 1) : null],
                    server.tokens ?? (server.active === 0 ? 0 : null),
                    { kind: 'inference', label: 'Generation', ceiling: 20, unit: 'tok/s', adaptive: true },
                    { status, model: server.model,
                        qualifier: onlineServers.length > 1 ? `Port ${server.port}` : null });
            }
        }
        this.panelReadings.disk = panelTransfer(totalRead, totalWrite, '↑↓', ['MiB/s', 'GiB/s', 'TiB/s'], 1024);
        this.updatePanelLabel();
        this.updateRows(rows, sample.diagnostics, memory);
        this.previous = sample;
    }

    appendNetwork(interfaces, previous, rate, add) {
        const isActive = link => link.status === 'up' || link.status === 'unknown';
        const oldInterfaces = new Map(previous.filter(isActive).map(link => [link.id, link]));
        let totalReceive = null;
        let totalTransmit = null;
        for (const link of interfaces.filter(isActive)) {
            const id = `network-${link.id}`;
            const old = oldInterfaces.get(link.id);
            const receive = link.receiveRate ?? rate(link.rx, old?.rx, 125000);
            const transmit = link.transmitRate ?? rate(link.tx, old?.tx, 125000);
            const throughput = receive !== null && transmit !== null ? receive + transmit : null;
            if (throughput !== null) {
                totalReceive = (totalReceive ?? 0) + receive;
                totalTransmit = (totalTransmit ?? 0) + transmit;
            }
            if (this['popup-network']) {
                add(id, 'Network', () => this.networkReadings(link, receive, transmit), throughput,
                { kind: 'network', label: 'Receive + transmit', ceiling: 10, unit: 'Mb/s', adaptive: true },
                { qualifier: link.name });
            }
        }
        this.panelReadings.network = panelTransfer(totalReceive, totalTransmit, '↓↑', ['Mb/s', 'Gb/s', 'Tb/s'], 1000);
    }

    networkReadings(link, receive, transmit) {
        const drops = [link.rx_dropped, link.tx_dropped].filter(Number.isFinite);
        const errors = [link.rx_errors, link.tx_errors].filter(Number.isFinite);
        const dropped = drops.length ? drops.reduce((sum, value) => sum + value, 0) : null;
        const failed = errors.length ? errors.reduce((sum, value) => sum + value, 0) : null;
        const counterText = [measure(dropped, 'drop'), measure(failed, 'err')].filter(Boolean).join(', ');
        const counterName = [measure(dropped, 'drops'), measure(failed, 'errors')].filter(Boolean).join(', ');
        const linkSpeed = link.speed_mbps >= 1000
            ? measure(link.speed_mbps / 1000, 'Gb/s link', link.speed_mbps % 1000 ? 1 : 0)
            : measure(link.speed_mbps, 'Mb/s link');
        return [
            directionalReading(receive, '↓', 'Receive', 'Mb/s'),
            directionalReading(transmit, '↑', 'Transmit', 'Mb/s'),
            linkSpeed ?? (link.wireless ? 'Wi-Fi' : 'Link up'),
            counterText ? { text: counterText, accessibleName: counterName } : null,
        ];
    }

    appendMemory(memory, add) {
        if (!memory)
            return;
        const { available, total, swap_used: swap, zram_used: zram, pressure } = memory;
        const usedPercent = total > 0 && available !== null
            ? 100 * Math.max(0, Math.min(1, (total - available) / total)) : null;
        this.panelReadings.memory = panelMeasure(usedPercent, '%', 0, 3);
        if (this['popup-memory']) {
            add('memory', 'Memory usage', () => {
                const used = Number.isFinite(total) && Number.isFinite(available)
                    ? Math.max(0, total - available) / GIB : null;
                const usedReading = measure(used, 'GiB', 1);
                const totalReading = measure(total === null ? null : total / GIB, 'GiB', 1);
                const availableReading = measure(available === null ? null : available / GIB, 'GiB avail.', 0);
                return [
                    usedReading && { text: usedReading, accessibleName: `${usedReading} used` },
                    totalReading && { text: usedReading ? `of ${totalReading}` : totalReading,
                        accessibleName: `${totalReading} total` },
                    availableReading && { text: availableReading, accessibleName: `${(available / GIB).toFixed(1)} GiB RAM available` },
                ];
            }, usedPercent, { kind: 'memory', label: 'Used', ceiling: 100, unit: '%' });
        }

        if (this['popup-memory-pressure']) {
            add('memory-pressure', 'Memory pressure', () => {
                const zramReading = zram === null ? null : zram >= 1000 * MIB
                    ? measure(zram / GIB, 'GiB zram', 1) : zram >= MIB
                        ? measure(zram / MIB, 'MiB zram') : measure(zram / 1024, 'KiB zram');
                return [
                    measure(pressure, '% stalled', 2),
                    measure(swap === null ? null : swap / GIB, 'GiB swap', 1),
                    zramReading,
                ];
            }, pressure, { kind: 'pressure', label: 'Stalls (10 s avg)', ceiling: 1, unit: '%', adaptive: true });
        }
    }

    updateDiagnostics(diagnostics, memory) {
        const rows = [];
        for (const sensor of this['popup-cooling'] ? diagnostics?.cooling ?? [] : []) {
            rows.push({ id: `cooling-${sensor.id}`, title: sensor.name,
                details: measure(sensor.value, sensor.unit, sensor.unit === '°C' ? 1 : 0) });
        }
        for (const link of this['popup-pcie'] ? diagnostics?.pcie ?? [] : []) {
            const current = pcieLink(link.speed_gt, link.width);
            const maximum = pcieLink(link.max_speed_gt, link.max_width);
            if (current) {
                rows.push({ id: `pcie-${link.id}`, title: 'PCIe', qualifier: link.name,
                    details: maximum && maximum !== current ? `${current} (max ${maximum})` : current });
            }
        }
        if (this['popup-health'] && (Number.isFinite(memory?.ecc_corrected)
            || Number.isFinite(memory?.ecc_uncorrected))) {
            rows.push({ id: 'memory-ecc', title: 'Memory errors',
                details: [measure(memory.ecc_corrected, 'corrected'),
                    measure(memory.ecc_uncorrected, 'uncorrected')].filter(Boolean).join(', ') });
        }
        if (this['popup-health'] && Number.isFinite(memory?.io_pressure))
            rows.push({ id: 'io-pressure', title: 'Disk I/O pressure',
                details: measure(memory.io_pressure, '% stalled', 2) });

        if (!rows.length && this.diagnosticsMenu.menu.isOpen)
            this.diagnosticsMenu.menu.close(false);
        this.diagnosticsMenu.actor.visible = rows.length > 0;
        this.syncRows(this.diagnosticsMenu.menu, this.diagnosticRows, rows);
    }

    updateRows(rows, diagnostics, memory) {
        const ids = new Set(rows.map(row => row.id));
        for (const id of this.history.keys()) {
            if (!ids.has(id))
                this.history.delete(id);
        }

        const popup = { rows, diagnostics, memory };
        if (this.menu.isOpen)
            this.renderPopup(popup);
        else
            this.pendingPopup = popup;
    }

    renderPopup({ rows, diagnostics, memory }) {
        this.pendingPopup = null;
        this.updateDiagnostics(diagnostics, memory);
        if (!rows.length && !this.diagnosticsMenu.actor.visible) {
            if (this['popup-cooling'] || this['popup-pcie'] || this['popup-health']) {
                const details = diagnostics?.pending ? 'Collecting readings…' : 'No readings available';
                rows.push({ id: 'hardware', title: 'Hardware details', details });
            } else {
                rows.push({ id: 'empty', title: 'No popup sections visible', details: 'Choose sections in Configure → Popup' });
            }
        }
        for (const row of rows) {
            if (!row.formatReadings)
                continue;
            row.readings = row.formatReadings();
            const status = row.readings.some(Boolean) ? null : row.status ?? 'Waiting for readings';
            row.details = row.model && status ? `${status} (${row.model})` : row.model || status;
        }
        this.syncRows(this.section, this.rows, rows);
    }

    syncRows(section, visible, rows) {
        const ids = rows.map(row => row.id);
        if (ids.join() !== [...visible.keys()].join()) {
            section.removeAll();
            visible.clear();
            for (const id of ids) {
                const row = new ReadingRow();
                section.addMenuItem(row);
                visible.set(id, row);
            }
        }
        const monitor = Main.layoutManager.findMonitorForActor(this.actor);
        const compact = monitor.width / global.ui_scale < COMPACT_POPUP_WIDTH;
        for (const row of rows)
            visible.get(row.id).update(row, this['popup-latest-value'], compact);
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new Pulse(metadata, orientation, panelHeight, instanceId);
}
