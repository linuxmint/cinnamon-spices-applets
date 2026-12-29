namespace CinnaMetrics {
  export interface HwmonMeasurementName {
    readonly kind: SensorKind; readonly prefix: string; readonly index: number; readonly item: "input" | "average";
  }

  export function parseHwmonValue(kind: SensorKind, text: string): number | null {
    const raw = integer(text);
    if (raw === null) return null; // In particular, an empty file is NOT a zero.
    if (kind === "temperature") {
      const value = raw / 1000;
      return value < -273.15 || value > 1000 ? null : value;
    }
    if (kind === "fan") return raw < 0 || raw > 1_000_000 ? null : raw; // zero RPM is valid
    if (kind === "voltage") {
      const value = raw / 1000; // hwmon ABI: millivolts
      return Math.abs(value) > 100_000 ? null : value;
    }
    if (kind === "current") {
      const value = raw / 1000; // milliamps
      return Math.abs(value) > 1_000_000 ? null : value;
    }
    if (kind === "power") {
      const value = raw / 1_000_000; // microwatts
      return Math.abs(value) > 1_000_000_000 ? null : value;
    }
    if (kind === "energy") {
      const value = raw / 1_000_000; // microjoules
      return Math.abs(value) > 1e15 ? null : value;
    }
    if (kind === "humidity") {
      const value = raw / 1000; // hwmon ABI: milli-percent
      return value < 0 || value > 100 ? null : value;
    }
    // freqN_input is exposed in hertz by the hwmon ABI; normalize to MHz for UI/metrics.
    return raw < 0 || raw > 1e15 ? null : raw / 1_000_000;
  }

  /** A limit attribute; firmware that reports 0 (or less) for a limit means "not provided", not "0 °C/0 RPM". */
  export function hwmonLimit(kind: SensorKind, text: string | null): number | undefined {
    if (text === null) return undefined;
    const value = parseHwmonValue(kind, text);
    return value !== null && value > 0 ? value : undefined;
  }

  /**
   * fam15h_power misreports package power on Bristol Ridge APUs: ~0.1 W idle and
   * ~0.25 W at full load on a 65 W part. The whole package can never draw under
   * 1% of its TDP (power1_crit), so such a channel is broken, not low. Other
   * chips are left alone: small values are normal for NVMe or battery rails.
   */
  export function brokenPackagePower(chip: string, kind: SensorKind, value: number | null, critical: number | undefined): boolean {
    return kind === "power" && chip === "fam15h_power" && value !== null && critical !== undefined && value < critical * 0.01;
  }

  export function sensorMeasurementFromName(name: string): HwmonMeasurementName | null {
    const match = /^(temp|fan|in|curr|power|energy|freq|humidity)(\d+)_(input|average)$/.exec(name);
    if (!match) return null;
    const kinds: Record<string, SensorKind> = { temp: "temperature", fan: "fan", in: "voltage", curr: "current",
      power: "power", energy: "energy", freq: "frequency", humidity: "humidity" };
    const item = match[3] as "input" | "average";
    // Only voltage/current/power commonly define *_average in the standard ABI. Ignore strange average aliases elsewhere.
    if (item === "average" && !/^(?:in|curr|power)$/.test(match[1])) return null;
    return { kind: kinds[match[1]], prefix: match[1], index: Number(match[2]), item };
  }

  export function sensorIndexFromInputName(name: string): { kind: SensorKind; prefix: string; index: number } | null {
    const parsed = sensorMeasurementFromName(name);
    return parsed && parsed.item === "input" ? { kind: parsed.kind, prefix: parsed.prefix, index: parsed.index } : null;
  }

  export function sensorUnitForKind(kind: SensorKind): SensorUnit {
    return kind === "temperature" ? "celsius" : kind === "fan" ? "rpm" : kind === "voltage" ? "volts"
      : kind === "current" ? "amps" : kind === "power" ? "watts" : kind === "energy" ? "joules"
        : kind === "humidity" ? "percent" : "megahertz";
  }
  export function stableHwmonDevicePath(path: string): string { return path.replace(/\/hwmon\/hwmon\d+$/, ""); }
  export function hwmonSensorId(chip: string, device: string, stem: string): string {
    return `hwmon:${encodeURIComponent(chip)}:${encodeURIComponent(device)}:${stem}`;
  }
}
