// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export type AlertSeverity = "normal" | "attention" | "warning" | "critical";
  export type AlertPulseStyle = "subtle" | "normal";

  export interface AlertOptions {
    readonly levelsEnabled: boolean;
    readonly spikesEnabled: boolean;
    readonly popupColors: boolean;
    readonly pulseStyle: AlertPulseStyle;
    readonly customThresholds: boolean;
    readonly refreshIntervalSeconds: number;
    readonly cpuAttention: number; readonly cpuWarning: number; readonly cpuCritical: number; readonly cpuSpike: number;
    readonly ramAttention: number; readonly ramWarning: number; readonly ramCritical: number; readonly ramSpike: number;
    readonly storageAttention: number; readonly storageWarning: number; readonly storageCritical: number; readonly storageSpike: number;
    readonly temperatureAttention: number; readonly temperatureWarning: number; readonly temperatureCritical: number; readonly temperatureSpike: number;
    readonly batteryAttention: number; readonly batteryWarning: number; readonly batteryCritical: number;
  }

  export interface MetricAlertState {
    readonly severity: AlertSeverity;
    readonly spike: boolean;
  }

  type AlertDirection = "high" | "low";
  interface AlertPolicy {
    readonly direction: AlertDirection;
    readonly attention: number;
    readonly warning: number;
    readonly critical: number;
    readonly hysteresis: number;
    readonly spikeThreshold: number | null;
  }
  interface HistoryEntry { readonly value: number; readonly timestamp: number; readonly alarm: boolean; readonly source: string | null; }

  const severityRank: Readonly<Record<AlertSeverity, number>> = { normal: 0, attention: 1, warning: 2, critical: 3 };
  function finite(value: number): boolean { return Number.isFinite(value); }
  function clamp(value: number, min: number, max: number): number { return Math.max(min, Math.min(max, value)); }
  function sortedHigh(a: number, b: number, c: number): [number, number, number] {
    const values = [a, b, c].filter(finite).sort((x, y) => x - y);
    return [values[0] ?? 70, values[1] ?? 85, values[2] ?? 90];
  }
  function sortedLow(a: number, b: number, c: number): [number, number, number] {
    const values = [a, b, c].filter(finite).sort((x, y) => y - x);
    return [values[0] ?? 20, values[1] ?? 10, values[2] ?? 5];
  }

  export function defaultAlertOptions(): AlertOptions {
    return {
      levelsEnabled: true, spikesEnabled: true, popupColors: true, pulseStyle: "subtle", customThresholds: false,
      refreshIntervalSeconds: 5,
      cpuAttention: 70, cpuWarning: 85, cpuCritical: 90, cpuSpike: 25,
      ramAttention: 75, ramWarning: 85, ramCritical: 95, ramSpike: 12,
      storageAttention: 80, storageWarning: 90, storageCritical: 95, storageSpike: 10,
      temperatureAttention: 75, temperatureWarning: 85, temperatureCritical: 95, temperatureSpike: 10,
      batteryAttention: 20, batteryWarning: 10, batteryCritical: 5
    };
  }

  function temperatureReadingForMetric(snapshot: MetricsSnapshot, metricId: string, options: ViewOptions): SensorReading | null {
    if (metricId === "temperature.selected") return pickPrimaryTemperature(snapshot.hardware.sensors, options.temperatureSensor);
    if (metricId === "temperature.cpu.primary") return pickPrimaryTemperature(snapshot.hardware.sensors, "auto");
    if (metricId.startsWith("sensor:")) {
      const sensorId = metricId.slice("sensor:".length);
      return snapshot.hardware.sensors.find(reading => reading.sensor.id === sensorId && reading.sensor.kind === "temperature") ?? null;
    }
    return null;
  }

  /** Whether the metric shows a value kept from an earlier sample instead of a new reading. */
  function reusedValue(snapshot: MetricsSnapshot, metricId: string, reading: SensorReading | null): boolean {
    if (metricId.startsWith("gpu.")) return snapshot.gpu?.reused === true;
    if (metricId === "temperature.cpu.average")
      return snapshot.hardware.sensors.some(item => item.reused === true && cpuTemperatureScore(item.sensor) >= 0);
    return reading?.reused === true;
  }

  function cpuTemperatureLimits(snapshot: MetricsSnapshot): { max: number | null; critical: number | null } {
    const readings = snapshot.hardware.sensors.filter(reading => reading.sensor.kind === "temperature"
      && reading.status === "ok" && reading.value !== null && cpuTemperatureScore(reading.sensor) >= 0);
    const maxes = readings.map(reading => reading.sensor.max).filter((value): value is number => value !== undefined && finite(value));
    const criticals = readings.map(reading => reading.sensor.critical).filter((value): value is number => value !== undefined && finite(value));
    return { max: maxes.length ? Math.min(...maxes) : null, critical: criticals.length ? Math.min(...criticals) : null };
  }

  function automaticTemperaturePolicy(snapshot: MetricsSnapshot, metricId: string, options: ViewOptions, spikeThreshold: number): AlertPolicy {
    const reading = temperatureReadingForMetric(snapshot, metricId, options);
    const limits = metricId === "temperature.cpu.average" ? cpuTemperatureLimits(snapshot)
      : { max: reading?.sensor.max ?? null, critical: reading?.sensor.critical ?? null };
    const max = limits.max, critical = limits.critical;
    let attention = 75, warning = 85, criticalLevel = 95;
    if (max !== null && critical !== null && critical > max) {
      const gap = critical - max;
      attention = Math.max(0, max - Math.min(10, Math.max(5, gap / 2)));
      warning = max;
      criticalLevel = max + gap / 2;
    } else if (critical !== null && critical > 0) {
      attention = critical * 0.75; warning = critical * 0.85; criticalLevel = critical * 0.95;
    } else if (max !== null && max > 0) {
      attention = Math.max(0, max - 10); warning = max; criticalLevel = max + 10;
    }
    const [a, w, c] = sortedHigh(attention, warning, criticalLevel);
    return { direction: "high", attention: a, warning: w, critical: c, hysteresis: 3, spikeThreshold };
  }

  function policyFor(snapshot: MetricsSnapshot, definition: MetricDefinition, options: ViewOptions, alerts: AlertOptions): AlertPolicy | null {
    const id = definition.id;
    const thresholds = alerts.customThresholds ? alerts : defaultAlertOptions();
    if (id === "cpu.total.usage" || /^cpu\.core\..+\.usage$/.test(id)) {
      const [attention, warning, critical] = sortedHigh(thresholds.cpuAttention, thresholds.cpuWarning, thresholds.cpuCritical);
      return { direction: "high", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 3,
        spikeThreshold: Math.max(1, thresholds.cpuSpike) };
    }
    if (id === "memory.used.percent") {
      const [attention, warning, critical] = sortedHigh(thresholds.ramAttention, thresholds.ramWarning, thresholds.ramCritical);
      return { direction: "high", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 3,
        spikeThreshold: Math.max(1, thresholds.ramSpike) };
    }
    if (id === "storage.root.used.percent" || /^storage\.mount\..+\.usage$/.test(id)) {
      // Read-only and image filesystems (an install pendrive's iso9660, a squashfs
      // or a ro snapshot) are always "100% used" by design: not a full disk.
      const mount = id === "storage.root.used.percent" ? snapshot.storage?.root
        : (snapshot.storage?.mounts ?? []).find(item => metricIdForStorageMount(item.path, "usage") === id);
      if (mount && (mount.readOnly === true || /^(?:iso9660|udf|squashfs|erofs|cramfs)$/i.test(mount.fsType ?? ""))) return null;
      const [attention, warning, critical] = sortedHigh(thresholds.storageAttention, thresholds.storageWarning, thresholds.storageCritical);
      return { direction: "high", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 2,
        spikeThreshold: Math.max(1, thresholds.storageSpike) };
    }
    if (/^battery\..+\.capacity$/.test(id)) {
      // A low charge is only a problem while the battery is draining. Plugged in
      // (Charging/Full/Not charging) the same 8% is expected and recovering.
      const battery = (snapshot.battery?.batteries ?? []).find(item => metricIdForBattery(item.id, "capacity") === id);
      if (battery && !/^(?:discharging|unknown)$/i.test(battery.status)) return null;
      const [attention, warning, critical] = sortedLow(thresholds.batteryAttention, thresholds.batteryWarning, thresholds.batteryCritical);
      return { direction: "low", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 2,
        spikeThreshold: null };
    }
    if (definition.valueKind === "temperature") {
      if (!alerts.customThresholds) return automaticTemperaturePolicy(snapshot, id, options, Math.max(1, thresholds.temperatureSpike));
      const [attention, warning, critical] = sortedHigh(thresholds.temperatureAttention, thresholds.temperatureWarning, thresholds.temperatureCritical);
      return { direction: "high", attention, warning, critical, hysteresis: 3, spikeThreshold: Math.max(1, thresholds.temperatureSpike) };
    }
    // High GPU utilization, network/disk throughput, clocks and IOPS are often
    // desirable workloads, not health problems. They intentionally have no
    // default severity policy. Hardware alarm bits still become critical below.
    return null;
  }

  function nominalSeverity(value: number, policy: AlertPolicy): AlertSeverity {
    if (policy.direction === "high") {
      if (value >= policy.critical) return "critical";
      if (value >= policy.warning) return "warning";
      if (value >= policy.attention) return "attention";
    } else {
      if (value <= policy.critical) return "critical";
      if (value <= policy.warning) return "warning";
      if (value <= policy.attention) return "attention";
    }
    return "normal";
  }

  function exitedPreviousSeverity(value: number, policy: AlertPolicy, previous: AlertSeverity): boolean {
    if (previous === "normal") return true;
    const threshold = previous === "critical" ? policy.critical : previous === "warning" ? policy.warning : policy.attention;
    return policy.direction === "high" ? value < threshold - policy.hysteresis : value > threshold + policy.hysteresis;
  }

  function severityWithHysteresis(value: number, policy: AlertPolicy, previous: AlertSeverity): AlertSeverity {
    const next = nominalSeverity(value, policy);
    if (severityRank[next] >= severityRank[previous] || previous === "normal") return next;
    return exitedPreviousSeverity(value, policy, previous) ? next : previous;
  }

  /** Stateful alert logic is deliberately independent of St/Cinnamon actors.
   * It compares only consecutive real samples, applies hysteresis, suppresses
   * spikes after long gaps/suspend, and rate-limits the pulse per metric. */
  export class AlertEvaluator {
    private readonly history = new Map<string, HistoryEntry>();
    private readonly severities = new Map<string, AlertSeverity>();
    private readonly lastSpike = new Map<string, number>();

    evaluate(snapshot: MetricsSnapshot, registry: MetricRegistry, options: ViewOptions, alerts: AlertOptions,
      advanceHistory: boolean): ReadonlyMap<string, MetricAlertState> {
      const result = new Map<string, MetricAlertState>();
      const active = new Set<string>();
      const maxGap = Math.max(3, Math.min(30, Math.max(1, alerts.refreshIntervalSeconds) * 2.5 + 1));
      for (const definition of registry.getAll()) {
        const policy = policyFor(snapshot, definition, options, alerts);
        const sensorLike = definition.id.startsWith("sensor:");
        if (!policy && !sensorLike) continue;
        const sample = definition.resolve(snapshot, options);
        if (sample.status !== "ok" || typeof sample.value !== "number" || !Number.isFinite(sample.value)) continue;
        active.add(definition.id);
        // "Selected" and "primary" can move to another sensor: that is not a rise.
        const reading = temperatureReadingForMetric(snapshot, definition.id, options);
        const source = definition.id.startsWith("temperature.") ? reading?.sensor.id ?? null : null;
        const last = this.history.get(definition.id), previous = last?.source === source ? last : undefined;
        const oldSeverity = this.severities.get(definition.id) ?? "normal";
        let severity: AlertSeverity = "normal";
        if (alerts.levelsEnabled && policy) severity = severityWithHysteresis(sample.value, policy, oldSeverity);
        if (sample.alarm) severity = "critical";

        let spike = false;
        if (advanceHistory && alerts.spikesEnabled && previous && snapshot.timestamp > previous.timestamp
          && snapshot.timestamp - previous.timestamp <= maxGap) {
          const alarmTransition = Boolean(sample.alarm && !previous.alarm);
          let abrupt = false;
          if (policy?.spikeThreshold !== null && policy?.spikeThreshold !== undefined) {
            const delta = policy.direction === "high" ? sample.value - previous.value : previous.value - sample.value;
            abrupt = delta >= policy.spikeThreshold;
          }
          const lastSpike = this.lastSpike.get(definition.id) ?? -Infinity;
          const cooldown = Math.max(10, Math.max(1, alerts.refreshIntervalSeconds) * 2);
          // A genuinely abrupt transition INTO a sustained level must be visible
          // before the level color settles. This includes the first transition
          // into critical; once already critical, additional red pulses are
          // suppressed to avoid repetitive visual noise.
          const enteringCritical = severity === "critical" && oldSeverity !== "critical";
          if ((alarmTransition || abrupt) && (severity !== "critical" || enteringCritical)
            && snapshot.timestamp - lastSpike >= cooldown) {
            spike = true;
            this.lastSpike.set(definition.id, snapshot.timestamp);
          }
        }
        result.set(definition.id, { severity, spike });
        // Severity is presentation state and should follow threshold-setting
        // changes immediately. Raw-value history advances only on real samples,
        // so changing preferences can never manufacture a spike.
        this.severities.set(definition.id, severity);
        // A reused reading keeps its original time, or everything that happened
        // since then would look like a jump within one interval.
        if (advanceHistory && !(previous && reusedValue(snapshot, definition.id, reading)))
          this.history.set(definition.id, { value: sample.value, timestamp: snapshot.timestamp, alarm: Boolean(sample.alarm), source });
      }
      if (advanceHistory) {
        for (const id of Array.from(this.history.keys())) if (!active.has(id)) this.history.delete(id);
        for (const id of Array.from(this.severities.keys())) if (!active.has(id)) this.severities.delete(id);
        for (const id of Array.from(this.lastSpike.keys())) if (!active.has(id)) this.lastSpike.delete(id);
      }
      return result;
    }

    reset(): void { this.history.clear(); this.severities.clear(); this.lastSpike.clear(); }
  }
}
