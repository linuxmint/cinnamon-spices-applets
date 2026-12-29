// SPDX-License-Identifier: GPL-3.0-or-later
const Applet = imports.ui.applet;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const GLibApplet = imports.gi.GLib;
const StApplet = imports.gi.St;
const CINNAMETRICS_VERSION = "0.9.1";

class CinnaMetricsApplet extends Applet.Applet {
  private readonly metadata: CinnaMetrics.AppletMetadata;
  private readonly sensorManager: CinnaMetrics.SensorManager;
  private readonly metricRegistry = new CinnaMetrics.MetricRegistry();
  private readonly settings: any;
  private readonly metricsMenu: CinnaMetrics.MetricsMenu;
  private readonly loop: CinnaMetrics.SamplingLoop<CinnaMetrics.MetricsSnapshot>;
  private readonly overview = imports.ui.main?.overview;
  private readonly expo = imports.ui.main?.expo;
  private readonly compositorSignals: { source: any; id: number }[] = [];
  private compositorQuietUntil = 0;
  private readonly i18n: CinnaMetrics.I18n;
  private readonly icons: CinnaMetrics.IconService;
  private readonly panelView: CinnaMetrics.PanelView;
  private readonly alertEvaluator = new CinnaMetrics.AlertEvaluator();
  private latestSnapshot: CinnaMetrics.MetricsSnapshot | null = null;
  private latestAlertStates: ReadonlyMap<string, CinnaMetrics.MetricAlertState> = new Map();
  private disposed = false;
  private ready = false;
  private choicesSignature = "";
  private lastErrorAt = -Infinity;
  private lastTooltip = "";
  private tooltipAllocationSignal: number | null = null;
  private tooltipRestoreSource: number | null = null;
  private refreshInterval = 5;
  private orientation: number;

  // v0.3 compatibility values are kept for one-time layout migration.
  private showCpu = true;
  private showMemory = true;
  private showNetwork = true;
  private showTemperature = true;
  private memoryFormat: "percent" | "used" | "used-total" = "percent";

  private panelLayout: unknown = [];
  private panelLayoutVersion = 0;
  private temperatureSensor = "auto";
  private temperatureUnit: "celsius" | "fahrenheit" = "celsius";
  private networkInterface = "auto";
  private rateUnit: "bytes" | "bits" = "bytes";
  private panelSpacing = 2;
  private precisionProfile: CinnaMetrics.PrecisionProfile = "clean";
  private iconSource: "applet" | "system" | "none" = "applet";
  private panelStyle: CinnaMetrics.PanelStyle = "icons";
  private popupIcons = true;
  private panelLabels = false;
  private popupClickToggle = true;
  private popupShowStatus = true;
  private popupShowHint = true;
  private popupCompact = true;
  private popupRememberGroups = false;
  private iconFallback = true;
  private iconSize = 0;
  private panelFixedWidths = false;
  private systemCpuIcon = "";
  private systemMemoryIcon = "";
  private systemTemperatureIcon = "";
  private systemDownloadIcon = "";
  private systemUploadIcon = "";
  private alertsEnabled = true;
  private spikeAlertsEnabled = true;
  private alertPulseStyle: CinnaMetrics.AlertPulseStyle = "subtle";
  private alertPopupColors = true;
  private customAlertThresholds = false;
  private cpuAlertAttention = 70;
  private cpuAlertWarning = 85;
  private cpuAlertCritical = 90;
  private cpuSpikeThreshold = 25;
  private ramAlertAttention = 75;
  private ramAlertWarning = 85;
  private ramAlertCritical = 95;
  private ramSpikeThreshold = 12;
  private storageAlertAttention = 80;
  private storageAlertWarning = 90;
  private storageAlertCritical = 95;
  private storageSpikeThreshold = 10;
  private temperatureAlertAttention = 75;
  private temperatureAlertWarning = 85;
  private temperatureAlertCritical = 95;
  private temperatureSpikeThreshold = 10;
  private batteryAlertAttention = 20;
  private batteryAlertWarning = 10;
  private batteryAlertCritical = 5;
  private resettableKeys: readonly string[] = [];
  private appliedLayout = "";
  private samplesReceived = 0;

  constructor(metadata: CinnaMetrics.AppletMetadata, orientation: number, panelHeight: number, instanceId: number) {
    super(orientation, panelHeight, instanceId);
    this.metadata = metadata;
    this.orientation = orientation;
    this.setAllowedLayout(Applet.AllowedLayout.BOTH);
    CinnaMetrics.configureTranslations(metadata.uuid);
    this.i18n = new CinnaMetrics.I18n();
    // Cinnamon intentionally hides panel tooltips when the owning applet is
    // reallocated. Metric text can change the applet width every sample, so
    // restore a tooltip that was already visible while the pointer stays put.
    this.tooltipAllocationSignal = this.actor.connect("notify::allocation", () => this.onAppletAllocationChanged());
    this.sensorManager = new CinnaMetrics.SensorManager(new CinnaMetrics.FileReader());
    this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
    const bindings: [string, string][] = [
      ["refresh-interval", "refreshInterval"],
      ["show-cpu", "showCpu"], ["show-memory", "showMemory"], ["show-network", "showNetwork"],
      ["show-temperature", "showTemperature"], ["memory-format", "memoryFormat"],
      ["panel-labels", "panelLabels"], ["popup-click-toggle", "popupClickToggle"],
      ["popup-show-status", "popupShowStatus"], ["popup-show-hint", "popupShowHint"], ["popup-compact", "popupCompact"], ["popup-remember-groups", "popupRememberGroups"],
      ["panel-layout", "panelLayout"], ["panel-layout-version", "panelLayoutVersion"],
      ["temperature-sensor", "temperatureSensor"], ["temperature-unit", "temperatureUnit"],
      ["network-interface", "networkInterface"], ["rate-unit", "rateUnit"], ["panel-spacing", "panelSpacing"], ["panel-fixed-widths", "panelFixedWidths"],
      ["precision-profile", "precisionProfile"],
      ["icon-source", "iconSource"], ["panel-style", "panelStyle"], ["popup-icons", "popupIcons"],
      ["icon-fallback", "iconFallback"], ["icon-size", "iconSize"], ["system-cpu-icon", "systemCpuIcon"],
      ["system-memory-icon", "systemMemoryIcon"], ["system-temperature-icon", "systemTemperatureIcon"],
      ["system-download-icon", "systemDownloadIcon"], ["system-upload-icon", "systemUploadIcon"],
      ["alerts-enabled", "alertsEnabled"], ["spike-alerts-enabled", "spikeAlertsEnabled"],
      ["alert-pulse-style", "alertPulseStyle"], ["alert-popup-colors", "alertPopupColors"],
      ["custom-alert-thresholds", "customAlertThresholds"],
      ["cpu-alert-attention", "cpuAlertAttention"], ["cpu-alert-warning", "cpuAlertWarning"], ["cpu-alert-critical", "cpuAlertCritical"],
      ["cpu-spike-threshold", "cpuSpikeThreshold"], ["ram-alert-attention", "ramAlertAttention"], ["ram-alert-warning", "ramAlertWarning"],
      ["ram-alert-critical", "ramAlertCritical"], ["ram-spike-threshold", "ramSpikeThreshold"],
      ["storage-alert-attention", "storageAlertAttention"], ["storage-alert-warning", "storageAlertWarning"],
      ["storage-alert-critical", "storageAlertCritical"], ["storage-spike-threshold", "storageSpikeThreshold"],
      ["temperature-alert-attention", "temperatureAlertAttention"], ["temperature-alert-warning", "temperatureAlertWarning"],
      ["temperature-alert-critical", "temperatureAlertCritical"], ["temperature-spike-threshold", "temperatureSpikeThreshold"],
      ["battery-alert-attention", "batteryAlertAttention"], ["battery-alert-warning", "batteryAlertWarning"],
      ["battery-alert-critical", "batteryAlertCritical"]];
    for (const [key, property] of bindings) this.settings.bind(key, property, () => this.onSettingsChanged(key));
    this.resettableKeys = bindings.map(([key]) => key).filter(key => this.isResettable(key));
    this.restoreChoices();
    this.migratePanelLayout();

    this.icons = new CinnaMetrics.IconService(metadata.path ?? "", () => this.refreshAppearance());
    this.panelView = new CinnaMetrics.PanelView(this.icons, this.metricRegistry, this.i18n, orientation);
    this.actor.add(this.panelView.actor, { x_align: StApplet.Align.MIDDLE, x_fill: false, y_align: StApplet.Align.MIDDLE, y_fill: false });
    this.metricsMenu = new CinnaMetrics.MetricsMenu(this, orientation, this.i18n, this.options(),
      () => this.sensorManager.requestRescan(), this.icons, this.appearance(), metric => this.togglePanelMetric(metric), () => this.configureApplet(0));
    this.metricsMenu.setInteraction(this.interaction());
    this.metricsMenu.setPinnedMetrics(CinnaMetrics.pinnedMetricIds(this.layout()));

    const host: CinnaMetrics.TimerHost = {
      now: () => GLibApplet.get_monotonic_time() / 1000,
      schedule: (ms, callback) => Mainloop.timeout_add(Math.ceil(ms), () => { callback(); return GLibApplet.SOURCE_REMOVE; }),
      cancel: id => Mainloop.source_remove(id),
    };
    const holdThroughHandoff = () => { this.compositorQuietUntil = host.now() + 95; };
    for (const source of [this.overview, this.expo]) {
      if (!source || typeof source.connect !== "function") continue;
      this.compositorSignals.push(
        { source, id: source.connect("shown", holdThroughHandoff) },
        { source, id: source.connect("hidden", holdThroughHandoff) });
    }
    this.loop = new CinnaMetrics.SamplingLoop(host, () => this.sensorManager.sample(this.networkInterface, this.sampleDemand()),
      snapshot => this.receive(snapshot), error => this.reportError(error),
      () => this.overview?.animationInProgress === true || this.expo?.animationInProgress === true || host.now() < this.compositorQuietUntil);
    this.set_applet_tooltip(this.i18n.text("loading"));
    this.ready = true;
    // First sample starts now. A one-shot follow-up shortly afterwards warms
    // delta-based CPU/network/disk/GPU readings; the recurring cadence remains 5 s.
    this.loop.start(this.refreshInterval, 300);
  }


  private onAppletAllocationChanged(): void {
    const tooltip = (this as any)._applet_tooltip;
    if (this.disposed || !this.actor.has_pointer || !tooltip?.visible || tooltip.preventShow) return;
    this.scheduleTooltipRestore();
  }
  private scheduleTooltipRestore(): void {
    if (this.tooltipRestoreSource !== null) Mainloop.source_remove(this.tooltipRestoreSource);
    // Two idle turns make this run after Cinnamon's own allocation-triggered
    // tooltip hide regardless of signal callback ordering.
    this.tooltipRestoreSource = Mainloop.idle_add(() => {
      if (this.disposed) { this.tooltipRestoreSource = null; return GLibApplet.SOURCE_REMOVE; }
      this.tooltipRestoreSource = Mainloop.idle_add(() => {
        this.tooltipRestoreSource = null;
        const tooltip = (this as any)._applet_tooltip;
        if (!this.disposed && this.actor.has_pointer && tooltip && !tooltip.preventShow && tooltip.mousePosition) {
          try { tooltip.show(); } catch (error) { this.reportError(error); }
        }
        return GLibApplet.SOURCE_REMOVE;
      });
      return GLibApplet.SOURCE_REMOVE;
    });
  }
  private updateTooltip(text: string): void {
    if (text === this.lastTooltip) return;
    const tooltip = (this as any)._applet_tooltip;
    const wasVisible = Boolean(tooltip?.visible && this.actor.has_pointer && !tooltip.preventShow);
    this.set_applet_tooltip(text);
    this.lastTooltip = text;
    // Reposition after the tooltip text itself changes size, without requiring
    // another mouse movement and without interrupting a visible summary.
    if (wasVisible) this.scheduleTooltipRestore();
  }

  private options(): CinnaMetrics.ViewOptions {
    return { showCpu: this.showCpu, showMemory: this.showMemory, showNetwork: this.showNetwork,
      showTemperature: this.showTemperature, temperatureSensor: this.temperatureSensor,
      temperatureUnit: this.temperatureUnit, networkInterface: this.networkInterface, rateUnit: this.rateUnit,
      memoryFormat: this.memoryFormat, panelSpacing: this.panelSpacing, precisionProfile: this.precisionProfile };
  }
  /** Hidden readings stay in the snapshot but are refreshed in the background. */
  private sampleDemand(): CinnaMetrics.SampleDemand {
    const metrics = new Set(CinnaMetrics.pinnedMetricIds(this.layout()));
    if (metrics.has("temperature.selected") && this.temperatureSensor !== "auto")
      metrics.add(CinnaMetrics.metricIdForSensor(this.temperatureSensor));
    return { everything: Boolean(this.metricsMenu.menu.isOpen), metrics };
  }
  private layout(): readonly CinnaMetrics.PanelMetricConfig[] { return CinnaMetrics.normalizePanelLayout(this.panelLayout); }
  private animationsEnabled(): boolean {
    try { return StApplet.Settings?.get?.()?.animations_enabled !== false; }
    catch (_) { return true; }
  }
  private alertOptions(): CinnaMetrics.AlertOptions {
    return { levelsEnabled: this.alertsEnabled, spikesEnabled: this.spikeAlertsEnabled && this.animationsEnabled(), popupColors: this.alertPopupColors,
      pulseStyle: this.alertPulseStyle, customThresholds: this.customAlertThresholds, refreshIntervalSeconds: this.refreshInterval,
      cpuAttention: this.cpuAlertAttention, cpuWarning: this.cpuAlertWarning, cpuCritical: this.cpuAlertCritical, cpuSpike: this.cpuSpikeThreshold,
      ramAttention: this.ramAlertAttention, ramWarning: this.ramAlertWarning, ramCritical: this.ramAlertCritical, ramSpike: this.ramSpikeThreshold,
      storageAttention: this.storageAlertAttention, storageWarning: this.storageAlertWarning, storageCritical: this.storageAlertCritical,
      storageSpike: this.storageSpikeThreshold, temperatureAttention: this.temperatureAlertAttention,
      temperatureWarning: this.temperatureAlertWarning, temperatureCritical: this.temperatureAlertCritical,
      temperatureSpike: this.temperatureSpikeThreshold, batteryAttention: this.batteryAlertAttention,
      batteryWarning: this.batteryAlertWarning, batteryCritical: this.batteryAlertCritical };
  }
  private isAlertSetting(key: string): boolean {
    return key.startsWith("alert") || key.startsWith("spike-alert") || key.startsWith("custom-alert")
      || /^(?:cpu|ram|storage|temperature|battery)-(?:alert|spike)-/.test(key);
  }

  private appearance(): CinnaMetrics.AppearanceOptions {
    return { iconSource: this.iconSource, panelStyle: this.panelLabels ? "icons-labels" : "icons", popupIcons: this.popupIcons,
      iconFallback: this.iconFallback, iconSize: this.iconSize, fixedWidths: this.panelFixedWidths,
      systemNames: { cpu: this.systemCpuIcon, memory: this.systemMemoryIcon, temperature: this.systemTemperatureIcon,
        download: this.systemDownloadIcon, upload: this.systemUploadIcon } };
  }
  private interaction(): CinnaMetrics.PopupInteraction {
    return { clickToggle: this.popupClickToggle, showStatus: this.popupShowStatus,
      showHint: this.popupShowHint, compact: this.popupCompact, rememberGroups: this.popupRememberGroups };
  }
  private automaticIconSize(): number { return this.getPanelIconSize(imports.gi.St.IconType.SYMBOLIC) || 16; }

  private writeSetting(key: string, value: unknown): void {
    try { this.settings.setValue(key, value); }
    catch (error) { this.reportError(error); }
  }
  private writePanelLayout(layout: readonly CinnaMetrics.PanelMetricConfig[]): void {
    const clean = CinnaMetrics.normalizePanelLayout(layout);
    if (CinnaMetrics.panelLayoutEquals(clean, this.layout())) return;
    // bind() creates a persistent property setter. Assigning to the bound field
    // and calling setValue() used to save twice. Native setValue() does NOT invoke
    // its own change callback; explicitly refresh once after this one write.
    this.writeSetting("panel-layout", clean);
    if (this.ready) this.onSettingsChanged("panel-layout");
  }
  /**
   * After an applet update Cinnamon resets every combobox value missing from the
   * schema's own options (all detected sensors and interfaces) and, up to 6.6,
   * spin buttons at their limits. "generic" values survive, so keep a copy there.
   */
  private isResettable(key: string): boolean {
    return /^(?:temperature-sensor|network-interface|refresh-interval|panel-spacing)$/.test(key)
      || /-(?:alert-(?:attention|warning|critical)|spike-threshold)$/.test(key);
  }
  private restoreChoices(): void {
    const saved = this.settings.getValue("saved-choices");
    if (saved && typeof saved === "object") for (const key of this.resettableKeys) {
      const value = saved[key];
      if (value !== undefined && this.settings.getValue(key) === this.settings.getDefaultValue(key)) this.writeSetting(key, value);
    }
    this.rememberChoices();
  }
  private rememberChoices(): void {
    const choices: Record<string, unknown> = {};
    for (const key of this.resettableKeys) {
      const value = this.settings.getValue(key);
      if (value !== this.settings.getDefaultValue(key)) choices[key] = value;
    }
    if (JSON.stringify(choices) !== JSON.stringify(this.settings.getValue("saved-choices"))) this.writeSetting("saved-choices", choices);
  }
  private migratePanelLayout(): void {
    const version = Number(this.panelLayoutVersion) || 0;
    if (version >= CinnaMetrics.PANEL_LAYOUT_VERSION) return;
    let migrated = version >= 1 ? this.layout() : CinnaMetrics.migrateLegacyPanel({
      showCpu: Boolean(this.showCpu), showMemory: Boolean(this.showMemory), showTemperature: Boolean(this.showTemperature),
      showNetwork: Boolean(this.showNetwork), memoryFormat: this.memoryFormat });
    if (version >= 1 && version < 3) migrated = CinnaMetrics.migrateDefaultTemperatureV3(migrated);
    if (version >= 1 && version < 4) migrated = CinnaMetrics.migrateDefaultPrecisionV4(migrated);
    this.writeSetting("panel-layout", migrated);
    this.writeSetting("panel-labels", this.panelStyle !== "icons");
    if (this.panelStyle === "text") this.writeSetting("icon-source", "none");
    this.writeSetting("panel-layout-version", CinnaMetrics.PANEL_LAYOUT_VERSION);
  }

  on_reset_panel_layout(): void {
    this.writePanelLayout(CinnaMetrics.migrateLegacyPanel({ showCpu: true, showMemory: true, showTemperature: true,
      showNetwork: true, memoryFormat: "percent" }));
  }
  on_clear_panel_layout(): void { this.writePanelLayout(this.layout().map(row => ({ ...row, enabled: false }))); }
  on_rescan_sensors(): void { if (this.ready && !this.disposed) this.sensorManager.requestRescan(); }
  private togglePanelMetric(metric: string): void {
    const next = CinnaMetrics.toggleMetricInLayout(this.layout(), metric);
    this.writePanelLayout(next);
  }

  private refreshAppearance(): void {
    if (!this.ready || this.disposed) return;
    this.metricsMenu.setAppearance(this.appearance());
    if (this.latestSnapshot) this.present(this.latestSnapshot);
  }
  on_applet_added_to_panel(): void {
    CinnaMetrics.configureTranslations(this.metadata.uuid);
    this.lastTooltip = "";
    this.refreshAppearance();
  }
  on_panel_height_changed(): void { this.refreshAppearance(); }
  on_panel_icon_size_changed(): void { this.refreshAppearance(); }
  on_orientation_changed(orientation: number): void {
    this.orientation = orientation;
    // AppletPopupMenu and PanelItemTooltip already follow Cinnamon's native
    // orientation-changed signal. Only our metric actor needs explicit reflow.
    if (!this.ready || this.disposed || !this.panelView) return;
    this.panelView.setOrientation(orientation);
    if (this.latestSnapshot) this.present(this.latestSnapshot);
  }
  on_applet_clicked(): void {
    if (!this.ready || this.disposed) return;
    this.metricsMenu.toggle();
    // Show the last known values at once; bring the hidden ones up to date next.
    if (this.metricsMenu.menu.isOpen) this.loop.sampleSoon();
  }

  /** Migrate persisted dynamic metric ids only after the current hardware
   * topology has been discovered. Kernel names such as sda/card0 are not
   * stable enough for user configuration; MetricRegistry records the safe
   * replacement when it can prove the same device identity. */
  private migrateDiscoveredMetricIds(): void {
    const current = this.layout();
    let changed = false;
    const migrated = current.map(row => {
      const metric = this.metricRegistry.migrationTarget(row.metric);
      if (metric === row.metric) return row;
      changed = true;
      return { ...row, metric };
    });
    if (changed) {
      this.writeSetting("panel-layout", migrated);
      this.metricsMenu.setPinnedMetrics(CinnaMetrics.pinnedMetricIds(migrated));
    }
  }

  private onSettingsChanged(key: string): void {
    if (!this.ready || this.disposed) return;
    // Never write back to a bound property from its change callback.
    if (this.resettableKeys.includes(key)) this.rememberChoices();
    // "Reset to defaults" and "Import" also replace the internal values. Without
    // its version the layout would be rebuilt as a legacy one at the next start.
    if (key === "panel-layout-version") {
      if (Number(this.panelLayoutVersion) >= 1) this.migratePanelLayout();
      else this.writeSetting("panel-layout-version", CinnaMetrics.PANEL_LAYOUT_VERSION);
    }
    this.choicesSignature = ""; // compare the stored catalog again
    // Up to Cinnamon 6.6 arrays are compared by identity, so changing anything in
    // the settings window also reports an identical panel-layout.
    const layout = JSON.stringify(this.layout());
    if (key === "panel-layout" && layout === this.appliedLayout) return;
    this.appliedLayout = layout;
    this.metricsMenu.setInteraction(this.interaction());
    this.metricsMenu.setAppearance(this.appearance());
    this.metricsMenu.setPinnedMetrics(CinnaMetrics.pinnedMetricIds(this.layout()));
    if (key === "refresh-interval") this.loop.setInterval(this.refreshInterval);
    // These can put a reading on screen that was not being sampled every time.
    if (/^(?:network-interface|temperature-sensor)$/.test(key) || (key === "panel-layout" && !this.metricsMenu.menu.isOpen)) this.loop.sampleSoon();
    if (this.latestSnapshot) {
      this.metricRegistry.update(this.latestSnapshot, this.options(), this.i18n);
      if (this.isAlertSetting(key) || key === "refresh-interval" || key === "temperature-sensor")
        this.latestAlertStates = this.alertEvaluator.evaluate(this.latestSnapshot, this.metricRegistry, this.options(), this.alertOptions(), false);
      this.migrateDiscoveredMetricIds();
      this.present(this.latestSnapshot);
      this.updateChoices(this.latestSnapshot);
    }
  }

  private receive(snapshot: CinnaMetrics.MetricsSnapshot): void {
    if (this.disposed) return;
    this.latestSnapshot = snapshot;
    this.samplesReceived++;
    this.metricRegistry.update(snapshot, this.options(), this.i18n);
    this.latestAlertStates = this.alertEvaluator.evaluate(snapshot, this.metricRegistry, this.options(), this.alertOptions(), true);
    this.migrateDiscoveredMetricIds();
    this.present(snapshot);
    this.updateChoices(snapshot);
    if (snapshot.errors.length) this.reportError(new Error(`Provider failure: ${snapshot.errors.join(", ")}`));
  }

  private present(snapshot: CinnaMetrics.MetricsSnapshot): void {
    const options = this.options();
    const layout = this.layout();
    // Cinnamon's _panelHeight is the panel thickness: its width when vertical.
    this.panelView.setPanelThickness(Number((this as any)._panelHeight) || 0);
    this.panelView.update(snapshot, options, this.appearance(), layout, this.automaticIconSize(), this.latestAlertStates, this.alertOptions());
    this.actor.accessible_name = this.panelView.actor.accessible_name;
    this.updateTooltip(CinnaMetrics.formatTooltipSummary(snapshot, options, layout, this.metricRegistry, this.i18n,
      { version: CINNAMETRICS_VERSION, refreshInterval: this.refreshInterval, maxMetricRows: 8 }));
    this.metricsMenu.receive(snapshot, options, this.latestAlertStates, this.alertPopupColors);
  }

  private updateChoices(snapshot: CinnaMetrics.MetricsSnapshot): void {
    // The first sample still lacks everything measured as a difference.
    if (this.samplesReceived < 2) return;
    const signature = JSON.stringify([this.metricRegistry.revision, this.temperatureSensor, this.networkInterface]);
    if (signature === this.choicesSignature) return;
    this.choicesSignature = signature;
    const sensors: Record<string, string> = { [this.i18n.text("auto")]: "auto" };
    const networks: Record<string, string> = { [this.i18n.text("auto")]: "auto", [this.i18n.text("sum")]: "sum" };
    const groups = new Map<string, number>();
    for (const reading of snapshot.hardware.sensors) {
      const sensor = reading.sensor;
      if (sensor.kind !== "temperature") continue;
      if (!groups.has(sensor.groupId)) groups.set(sensor.groupId, groups.size + 1);
      const stem = sensor.sourcePath.slice(sensor.sourcePath.lastIndexOf("/") + 1).replace("_input", "");
      sensors[`${this.i18n.group(sensor.group)} #${groups.get(sensor.groupId)} / ${this.i18n.sensorLabel(sensor.label)} (${stem})`] = sensor.id;
    }
    if (this.temperatureSensor !== "auto" && !Object.values(sensors).includes(this.temperatureSensor)) sensors[this.i18n.text("missing")] = this.temperatureSensor;
    for (const iface of snapshot.network?.interfaces ?? []) networks[iface.name] = `iface:${iface.name}`;
    if (!["auto", "sum"].includes(this.networkInterface) && !Object.values(networks).includes(this.networkInterface)) networks[this.i18n.text("missing")] = this.networkInterface;

    const definitions = this.metricRegistry.getAll().slice().sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
    const catalog = definitions.map(d => ({ id: d.id, label: d.label, shortLabel: d.shortLabel, group: d.group, kind: d.valueKind }));
    // Each call rewrites the whole settings file, synchronously up to Cinnamon 6.6.
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
    if (!same(this.settings.getOptions("temperature-sensor"), sensors)) this.settings.setOptions("temperature-sensor", sensors);
    if (!same(this.settings.getOptions("network-interface"), networks)) this.settings.setOptions("network-interface", networks);
    if (!same(this.settings.getValue("metric-catalog"), catalog)) this.writeSetting("metric-catalog", catalog);
  }

  private reportError(error: unknown): void {
    if (this.disposed) return;
    const now = GLibApplet.get_monotonic_time() / 1_000_000;
    if (now - this.lastErrorAt < 60) return;
    this.lastErrorAt = now;
    global.logError(error instanceof Error ? error : new Error(String(error)));
  }

  on_applet_removed_from_panel(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ready = false;
    this.loop.stop();
    for (const entry of this.compositorSignals) {
      try { entry.source.disconnect(entry.id); } catch (_) { /* compositor may already be finalizing */ }
    }
    this.compositorSignals.length = 0;
    if (this.tooltipRestoreSource !== null) { Mainloop.source_remove(this.tooltipRestoreSource); this.tooltipRestoreSource = null; }
    if (this.tooltipAllocationSignal !== null) {
      try { this.actor.disconnect(this.tooltipAllocationSignal); } catch (_) { /* actor may already be finalizing */ }
      this.tooltipAllocationSignal = null;
    }
    this.alertEvaluator.reset();
    this.latestAlertStates = new Map();
    this.sensorManager.dispose();
    this.icons.dispose();
    try { this.metricsMenu.destroy(); }
    finally { this.panelView.destroy(); this.settings.finalize(); this.latestSnapshot = null; }
  }
}
function main(metadata: CinnaMetrics.AppletMetadata, orientation: number, panelHeight: number, instanceId: number): any {
  return new CinnaMetricsApplet(metadata, orientation, panelHeight, instanceId);
}
