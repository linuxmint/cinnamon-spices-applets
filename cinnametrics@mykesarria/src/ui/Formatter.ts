namespace CinnaMetrics {
  function valid(value: number | null | undefined): value is number { return value !== null && value !== undefined && Number.isFinite(value); }
  function formatRoundedDecimal(value: number, decimals: number): string {
    const places = Math.max(0, Math.min(3, Math.round(decimals) || 0));
    const text = places ? value.toFixed(places) : String(Math.round(value) || 0);
    return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
  }

  export function formatPercentPrecision(value: number | null | undefined, decimals = 0): string {
    if (!valid(value)) return "--%";
    return `${formatRoundedDecimal(value, decimals)}%`;
  }
  export function formatPercent(value: number | null | undefined): string { return formatPercentPrecision(value, 0); }
  export function formatRate(bytes: number | null | undefined, unit: "bytes" | "bits" = "bytes", decimals?: number): string {
    if (!valid(bytes) || bytes < 0) return "--";
    const base = unit === "bits" ? 1000 : 1024;
    const units = unit === "bits" ? ["bit/s", "kbit/s", "Mbit/s", "Gbit/s", "Tbit/s"] : ["B/s", "KiB/s", "MiB/s", "GiB/s", "TiB/s"];
    let value = bytes * (unit === "bits" ? 8 : 1), i = 0;
    const places = (): number => decimals ?? (i === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2);
    while (i < units.length - 1 && (value >= base || Number(value.toFixed(places())) >= base)) { value /= base; i++; }
    return `${value.toFixed(places())} ${units[i]}`;
  }
  export function formatBytes(bytes: number | null | undefined, decimals?: number): string {
    if (!valid(bytes) || bytes < 0) return "--";
    const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
    let value = bytes, i = 0;
    const places = (): number => decimals ?? (i >= 3 ? (value >= 100 ? 0 : value >= 10 ? 1 : 2) : 0);
    while (i < units.length - 1 && (value >= 1024 || Number(value.toFixed(places())) >= 1024)) { value /= 1024; i++; }
    return `${value.toFixed(places())} ${units[i]}`;
  }
  export function formatTemperature(value: number | null | undefined, unit: "celsius" | "fahrenheit" = "celsius", decimals = 0): string {
    const suffix = unit === "fahrenheit" ? "\u00b0F" : "\u00b0C";
    return `${valid(value) ? formatRoundedDecimal(unit === "fahrenheit" ? value * 9 / 5 + 32 : value, decimals) : "--"} ${suffix}`;
  }
  export function formatFrequency(mhz: number | null | undefined, decimals?: number): string {
    if (!valid(mhz) || mhz < 0) return "--";
    if (Number(mhz.toFixed(decimals ?? 0)) < 1000) return `${mhz.toFixed(decimals ?? 0)} MHz`;
    const ghz = mhz / 1000;
    return `${ghz.toFixed(decimals ?? (Number(ghz.toFixed(2)) < 10 ? 2 : 1))} GHz`;
  }
  export function formatPower(watts: number | null | undefined, decimals?: number): string {
    if (!valid(watts)) return "--";
    return `${formatRoundedDecimal(watts, decimals ?? (Math.abs(watts) >= 100 ? 0 : 1))} W`;
  }
  export function formatVoltage(volts: number | null | undefined, decimals = 2): string { return valid(volts) ? `${formatRoundedDecimal(volts, decimals)} V` : "--"; }
  export function formatCurrent(amps: number | null | undefined, decimals = 2): string { return valid(amps) ? `${formatRoundedDecimal(amps, decimals)} A` : "--"; }
  export function formatEnergy(joules: number | null | undefined, decimals = 1): string {
    if (!valid(joules) || joules < 0) return "--";
    if (joules >= 3600) return `${(joules / 3600).toFixed(decimals)} Wh`;
    if (Number(joules.toFixed(decimals)) >= 1000) return `${(joules / 1000).toFixed(decimals)} kJ`;
    return `${joules.toFixed(decimals)} J`;
  }
  export function formatDuration(seconds: number | null | undefined): string {
    if (!valid(seconds) || seconds < 0) return "--";
    const whole = Math.round(seconds), days = Math.floor(whole / 86400), hours = Math.floor((whole % 86400) / 3600), minutes = Math.floor((whole % 3600) / 60);
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    if (minutes) return `${minutes}m`;
    return `${whole}s`;
  }
  export function formatSensorValue(reading: SensorReading, i18n: I18n, options: ViewOptions, decimals = 0): string {
    if (reading.status !== "ok" || reading.value === null) return i18n.status(reading.status === "ok" ? "unavailable" : reading.status);
    const unit = reading.sensor.unit;
    const value = unit === "celsius" ? formatTemperature(reading.value, options.temperatureUnit, decimals)
      : unit === "rpm" ? `${Math.round(reading.value)} RPM`
      : unit === "volts" ? formatVoltage(reading.value)
      : unit === "amps" ? formatCurrent(reading.value)
      : unit === "watts" ? formatPower(reading.value)
      : unit === "joules" ? formatEnergy(reading.value)
      : unit === "percent" ? formatPercentPrecision(reading.value, decimals)
      : formatFrequency(reading.value);
    return reading.alarm ? `${value} !` : value;
  }
  export interface PanelReading { readonly kind: IconKind; readonly prefix: string; readonly value: string; }
  export function panelReadings(snapshot: MetricsSnapshot, options: ViewOptions): readonly PanelReading[] {
    const segments: PanelReading[] = [];
    if (options.showCpu) segments.push({ kind: "cpu", prefix: "CPU", value: formatPercent(snapshot.cpu?.percent) });
    if (options.showMemory) {
      const m = snapshot.memory;
      const value = options.memoryFormat === "used" ? formatBytes(m?.usedBytes) : options.memoryFormat === "used-total"
        ? `${formatBytes(m?.usedBytes)}/${formatBytes(m?.totalBytes)}` : formatPercent(m?.percent);
      segments.push({ kind: "memory", prefix: "RAM", value });
    }
    if (options.showTemperature) {
      if (options.temperatureSensor === "auto") {
        const average = cpuAverageTemperature(snapshot.hardware.sensors);
        if (average !== null) segments.push({ kind: "temperature", prefix: "TEMP",
          value: formatTemperature(average, options.temperatureUnit, 0)
            + (cpuAverageTemperatureAlarm(snapshot.hardware.sensors) ? " !" : "") });
      } else {
        const reading = pickPrimaryTemperature(snapshot.hardware.sensors, options.temperatureSensor);
        segments.push({ kind: "temperature", prefix: "TEMP",
          value: formatTemperature(reading?.status === "ok" ? reading.value : null, options.temperatureUnit, 0)
            + (reading?.alarm && reading.status === "ok" ? " !" : "") });
      }
    }
    if (options.showNetwork) segments.push(
      { kind: "download", prefix: "\u2193", value: formatRate(snapshot.network?.rxBytesPerSecond, options.rateUnit) },
      { kind: "upload", prefix: "\u2191", value: formatRate(snapshot.network?.txBytesPerSecond, options.rateUnit) });
    return segments;
  }
  export function formatPanel(snapshot: MetricsSnapshot, options: ViewOptions): string {
    const spacing = Math.min(6, Math.max(1, Math.round(options.panelSpacing) || 2));
    return panelReadings(snapshot, options).map(item => `${item.prefix} ${item.value}`).join(" ".repeat(spacing)) || "CinnaMetrics";
  }
  export function formatFixedBytes(bytes: number | null | undefined, unit: "gib" | "mib", decimals = 0): string {
    if (!valid(bytes) || bytes < 0) return "--";
    const divisor = unit === "gib" ? 1024 ** 3 : 1024 ** 2;
    return `${(bytes / divisor).toFixed(Math.max(0, Math.min(3, decimals)))} ${unit === "gib" ? "GiB" : "MiB"}`;
  }
  export function formatFixedDecimalBytes(bytes: number | null | undefined, unit: "gb" | "mb", decimals = 0): string {
    if (!valid(bytes) || bytes < 0) return "--";
    const divisor = unit === "gb" ? 1000 ** 3 : 1000 ** 2;
    return `${(bytes / divisor).toFixed(Math.max(0, Math.min(3, decimals)))} ${unit === "gb" ? "GB" : "MB"}`;
  }
  export function precisionProfileDecimals(profile: PrecisionProfile): number {
    return profile === "high" ? 2 : profile === "standard" ? 1 : 0;
  }
  export function inheritedMetricPrecision(definition: MetricDefinition, config: PanelMetricConfig, options: ViewOptions): number {
    if (config.precision >= 0) return Math.max(0, Math.min(3, Math.round(config.precision)));
    const quick = config.format === 1 || config.format === 5 || definition.valueKind === "percent" || definition.valueKind === "temperature";
    if (quick) return precisionProfileDecimals(options.precisionProfile);
    if (definition.valueKind === "frequency" || definition.valueKind === "bytes") return 2;
    if (definition.valueKind === "power" || definition.valueKind === "energy" || definition.valueKind === "latency") return 1;
    if (definition.valueKind === "voltage" || definition.valueKind === "current") return 2;
    if (definition.valueKind === "number" && /^cpu\.load\./.test(definition.id)) return 2;
    return 0;
  }
  export function formatMetricSample(definition: MetricDefinition, sample: MetricSample, config: PanelMetricConfig,
    options: ViewOptions, i18n: I18n): string {
    const decimals = inheritedMetricPrecision(definition, config, options);
    if (sample.status !== "ok" || sample.value === null) {
      if (definition.valueKind === "temperature" && (sample.status === "unavailable" || sample.status === "ok"))
        return formatTemperature(null, options.temperatureUnit, decimals);
      return i18n.status(sample.status === "ok" ? "unavailable" : sample.status);
    }
    if (typeof sample.value === "string") return sample.value;
    const value = sample.value;
    const format = compatibleMetricFormats(definition.valueKind).includes(config.format) ? config.format : 0;
    if (definition.zeroMeansIdle && value === 0) return i18n.text("idle");
    let result: string;
    const explicitDecimals = config.precision >= 0 ? decimals : undefined;
    if (format === 1) result = `${value.toFixed(decimals)}%`;
    else if (format === 2) result = formatBytes(value, explicitDecimals);
    else if (format === 3) result = formatFixedBytes(value, "gib", decimals);
    else if (format === 4) result = formatFixedBytes(value, "mib", decimals);
    else if (format === 5) result = formatTemperature(value, options.temperatureUnit, decimals);
    else if (format === 6) result = formatRate(value, options.rateUnit, explicitDecimals);
    else if (format === 7) result = value.toFixed(decimals);
    else if (format === 8) result = formatFixedDecimalBytes(value, "gb", decimals);
    else if (format === 9) result = formatFixedDecimalBytes(value, "mb", decimals);
    else if (definition.valueKind === "percent") result = decimals ? `${value.toFixed(decimals)}%` : formatPercent(value);
    else if (definition.valueKind === "bytes") result = formatBytes(value, explicitDecimals);
    else if (definition.valueKind === "temperature") result = formatTemperature(value, options.temperatureUnit, decimals);
    else if (definition.valueKind === "rate") result = formatRate(value, options.rateUnit, explicitDecimals);
    else if (definition.valueKind === "rpm") result = `${Math.round(value)} RPM`;
    else if (definition.valueKind === "iops") result = `${value.toFixed(decimals)} IOPS`;
    // Inherited precision is adaptive: 0 decimals in MHz, 2 (or 1 above 10 GHz) in GHz.
    else if (definition.valueKind === "frequency") result = formatFrequency(value, explicitDecimals);
    else if (definition.valueKind === "power") result = formatPower(value, decimals);
    else if (definition.valueKind === "voltage") result = formatVoltage(value, decimals);
    else if (definition.valueKind === "current") result = formatCurrent(value, decimals);
    else if (definition.valueKind === "energy") result = formatEnergy(value, Math.max(1, decimals));
    else if (definition.valueKind === "duration") result = formatDuration(value);
    else if (definition.valueKind === "dbm") result = `${value.toFixed(decimals)} dBm`;
    else if (definition.valueKind === "mbps") result = `${value.toFixed(decimals)} Mbps`;
    else if (definition.valueKind === "latency") result = `${value.toFixed(decimals)} ms`;
    else result = value.toFixed(decimals);
    return sample.alarm ? `${result} !` : result;
  }
  /** Compact presentation used only on narrow vertical panels. The full value
   * remains available through accessibility and the tooltip. This never changes
   * the underlying metric precision; it only abbreviates unit names. */
  export function compactVerticalMetricValue(value: string, kind: MetricValueKind | null): string {
    const trimmed = value.trim();
    const alarm = trimmed.endsWith(" !");
    let core = alarm ? trimmed.slice(0, -2).trim() : trimmed;
    if (!core || /^--/.test(core)) return trimmed;
    if (kind === "temperature") core = core.replace(/\s*°[CF]$/u, "°");
    else if (kind === "bytes") core = core
      .replace(/\s+(?:KiB|KB)$/u, "K").replace(/\s+(?:MiB|MB)$/u, "M")
      .replace(/\s+(?:GiB|GB)$/u, "G").replace(/\s+(?:TiB|TB)$/u, "T").replace(/\s+(?:PiB|PB)$/u, "P");
    else if (kind === "rate") core = core
      .replace(/\s+KiB\/s$/u, "K/s").replace(/\s+MiB\/s$/u, "M/s").replace(/\s+GiB\/s$/u, "G/s").replace(/\s+TiB\/s$/u, "T/s")
      .replace(/\s+B\/s$/u, "B/s").replace(/\s+kbit\/s$/u, "kb/s").replace(/\s+Mbit\/s$/u, "Mb/s")
      .replace(/\s+Gbit\/s$/u, "Gb/s").replace(/\s+Tbit\/s$/u, "Tb/s").replace(/\s+bit\/s$/u, "b/s");
    // Rates are the widest vertical values ("12.1K/s" is 39px, wider than a 32px
    // panel). The download/upload arrow already says "per second": drop "/s" and
    // keep at most three digits ("12K", "1.6K", "382K").
    if (kind === "rate") core = compactVerticalRate(core);
    else if (kind === "frequency") core = core.replace(/\s+GHz$/u, "G").replace(/\s+MHz$/u, "M");
    else if (kind === "rpm") core = core.replace(/\s+RPM$/u, "r");
    else if (kind === "iops") core = core.replace(/\s+IOPS$/u, "i");
    else if (kind === "mbps") core = core.replace(/\s+Mbps$/u, "M");
    else if (kind === "dbm") core = core.replace(/\s+dBm$/u, "dBm");
    else if (["power", "voltage", "current", "energy", "latency"].includes(kind ?? "")) core = core.replace(/\s+(?=(?:W|V|A|Wh|kJ|J|ms)$)/u, "");
    else if (kind === "text" && core.length > 8) core = `${core.slice(0, 7)}…`;
    return alarm ? `${core} !` : core;
  }
  function compactVerticalRate(core: string): string {
    const match = /^(\d+(?:\.\d+)?)([A-Za-z]+)\/s$/u.exec(core);
    if (!match) return core;
    const value = Number(match[1]);
    if (!Number.isFinite(value)) return core;
    const digits = value >= 9.95 || /^b$/i.test(match[2]) ? String(Math.round(value)) : value.toFixed(1);
    return `${digits}${match[2]}`;
  }
  export function compactVerticalMetricLabel(value: string): string {
    const clean = value.replace(/\s+/g, " ").trim();
    return clean.length <= 6 ? clean : `${clean.slice(0, 5)}…`;
  }

  export interface DynamicPanelReading {
    readonly config: PanelMetricConfig; readonly definition: MetricDefinition | null;
    readonly prefix: string; readonly value: string; readonly icon: IconKind;
  }
  export function dynamicPanelReadings(snapshot: MetricsSnapshot, options: ViewOptions, layout: readonly PanelMetricConfig[],
    registry: MetricRegistry, i18n: I18n): readonly DynamicPanelReading[] {
    const result: DynamicPanelReading[] = [];
    for (const config of normalizePanelLayout(layout)) {
      if (!config.enabled) continue;
      const definition = registry.get(config.metric);
      const prefix = config.label || definition?.shortLabel || i18n.tr("Missing sensor");
      if (!definition) {
        result.push({ config, definition: null, prefix, value: i18n.text("unavailable"), icon: "hardware" });
        continue;
      }
      result.push({ config, definition, prefix, value: formatMetricSample(definition, definition.resolve(snapshot, options), config, options, i18n),
        icon: definition.icon });
    }
    return result;
  }

  /**
   * Readings that would look identical in the panel: same icon and same kind of
   * value (e.g. GPU activity and GPU memory activity, both "gpu" icon + "%").
   * Only rows that inherit the label mode are returned; an explicit choice wins.
   * RAM "53%" next to RAM "3.95 GiB" is not ambiguous: the units differ.
   */
  export function ambiguousPanelReadings(readings: readonly DynamicPanelReading[],
    iconVisible: readonly boolean[]): ReadonlySet<number> {
    const groups = new Map<string, number[]>();
    readings.forEach((reading, index) => {
      if (!iconVisible[index] || !reading.definition) return;
      const key = `${reading.icon}|${reading.definition.valueKind}`;
      const members = groups.get(key) ?? [];
      members.push(index); groups.set(key, members);
    });
    const result = new Set<number>();
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      // Identical prefixes (duplicated rows) would not become distinguishable.
      if (new Set(members.map(index => readings[index].prefix)).size < 2) continue;
      for (const index of members) if (readings[index].config.labelMode === 0) result.add(index);
    }
    return result;
  }

  export interface TooltipSummaryOptions {
    readonly version: string;
    readonly refreshInterval: number;
    readonly maxMetricRows?: number;
  }
  interface TooltipMetricRow {
    readonly config: PanelMetricConfig;
    readonly definition: MetricDefinition;
    readonly label: string;
    readonly value: string;
  }
  function compactTooltipLabel(value: string): string {
    const clean = value.replace(/\s+/g, " ").trim();
    return clean.length <= 48 ? clean : `${clean.slice(0, 47).replace(/\s+$/, "")}…`;
  }
  function defaultTooltipLabel(config: PanelMetricConfig, definition: MetricDefinition, i18n: I18n): string {
    if (config.label.trim()) return compactTooltipLabel(config.label);
    const common: Record<string, string> = {
      "cpu.total.usage": "CPU",
      "cpu.frequency.average": i18n.tr("CPU frequency"),
      "temperature.selected": i18n.tr("Temperature"),
      "temperature.cpu.primary": i18n.tr("CPU temperature"),
      "temperature.cpu.average": i18n.tr("Average CPU temperature"),
      "memory.used.percent": "RAM",
      "memory.used.bytes": i18n.tr("RAM used"),
      "memory.available.bytes": i18n.tr("RAM available"),
      "memory.total.bytes": i18n.tr("RAM total"),
      "memory.used-total": "RAM",
      "network.selected.download": i18n.text("download"),
      "network.selected.upload": i18n.text("upload"),
      "network.selected.received": i18n.text("received"),
      "network.selected.sent": i18n.text("sent"),
      "network.selected.speed": i18n.text("linkSpeed"),
      "network.selected.signal": i18n.text("signal"),
      "storage.root.used.percent": i18n.tr("Storage /"),
      "storage.root.used.bytes": i18n.tr("Storage / used"),
      "storage.root.free.bytes": i18n.tr("Storage / free"),
      "storage.root.total.bytes": i18n.tr("Storage / total")
    };
    return compactTooltipLabel(common[config.metric] || definition.shortLabel || definition.label);
  }
  function tooltipMetricRows(snapshot: MetricsSnapshot, options: ViewOptions, layout: readonly PanelMetricConfig[],
    registry: MetricRegistry, i18n: I18n): readonly TooltipMetricRow[] {
    const provisional: TooltipMetricRow[] = [];
    for (const config of normalizePanelLayout(layout)) {
      if (!config.enabled) continue;
      const definition = registry.get(config.metric);
      if (!definition) continue;
      const sample = definition.resolve(snapshot, options);
      // A tooltip is a compact summary, not an error inventory. Permanently or
      // temporarily unavailable values stay out instead of becoming misleading
      // label-only/N/D rows. Fault/disabled/invalid states remain visible.
      if (sample.status === "unavailable" || (sample.status === "ok" && sample.value === null)) continue;
      provisional.push({ config, definition, label: defaultTooltipLabel(config, definition, i18n),
        value: formatMetricSample(definition, sample, config, options, i18n) });
    }
    const counts = new Map<string, number>();
    for (const row of provisional) counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
    const expanded = provisional.map(row => counts.get(row.label)! > 1 && !row.config.label.trim()
      ? { ...row, label: compactTooltipLabel(row.definition.label) } : row);
    const seen = new Map<string, number>();
    return expanded.map(row => {
      const index = (seen.get(row.label) ?? 0) + 1;
      seen.set(row.label, index);
      return index === 1 ? row : { ...row, label: compactTooltipLabel(`${row.label} #${index}`) };
    });
  }
  function tooltipInterface(snapshot: MetricsSnapshot): string | null {
    const selected = snapshot.network?.selected ?? [];
    if (!selected.length) return null;
    if (selected.length <= 2) return selected.join(" + ");
    return `${selected.slice(0, 2).join(" + ")} +${selected.length - 2}`;
  }
  /** Stable, capability-aware hover summary. It mirrors the metrics the user
   * actually enabled in the panel and uses their exact format/precision. */
  export function formatTooltipSummary(snapshot: MetricsSnapshot, options: ViewOptions, layout: readonly PanelMetricConfig[],
    registry: MetricRegistry, i18n: I18n, summary: TooltipSummaryOptions): string {
    const rows = tooltipMetricRows(snapshot, options, layout, registry, i18n);
    const maxRows = Math.max(3, Math.min(12, Math.round(summary.maxMetricRows ?? 8)));
    const lines: string[] = [`CinnaMetrics v${summary.version}`];
    if (rows.length) {
      for (const row of rows.slice(0, maxRows)) lines.push(`${row.label}: ${row.value}`);
      const hidden = rows.length - maxRows;
      if (hidden > 0) lines.push(i18n.plural("… +%d panel metric", "… +%d panel metrics", hidden));
    } else lines.push(i18n.tr("No active metric currently has a reading"));

    const footer: string[] = [];
    const iface = tooltipInterface(snapshot);
    if (iface) footer.push(`${i18n.text("interface")}: ${iface}`);
    const seconds = Math.max(1, Math.round(summary.refreshInterval) || 1);
    footer.push(i18n.format("Refresh: %d s", seconds));
    lines.push(footer.join(" · "));
    return lines.join("\n");
  }

}
