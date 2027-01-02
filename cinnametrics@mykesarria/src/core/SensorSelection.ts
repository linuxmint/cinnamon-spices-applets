namespace CinnaMetrics {
  export function cpuTemperatureScore(sensor: SensorDefinition): number {
    if (sensor.kind !== "temperature") return -1;
    const chip = sensor.group.toLowerCase().replace(/-/g, "_");
    const label = sensor.label.toLowerCase();
    // ACPI, NVMe, Wi-Fi, DIMM and GPU are never silently substituted for CPU.
    if (!/^(coretemp|k10temp|k8temp|zenpower|via_cputemp|peci_cputemp|cpu_thermal)(_|$)/.test(chip)) return -1;
    if (/tcontrol|tthrottle|tjmax/.test(label)) return -1;
    if (/package/.test(label)) return 150;
    if (/tdie|^die$/.test(label)) return 140;
    if (/tctl/.test(label)) return 120;
    if (/core/.test(label)) return 80;
    return 60;
  }
  export function pickPrimaryTemperature(readings: readonly SensorReading[], selected = "auto"): SensorReading | null {
    if (selected !== "auto") return readings.find(reading => reading.sensor.id === selected && reading.sensor.kind === "temperature") ?? null;
    return readings.filter(reading => reading.status === "ok" && reading.value !== null && cpuTemperatureScore(reading.sensor) >= 0)
      .slice().sort((a, b) => cpuTemperatureScore(b.sensor) - cpuTemperatureScore(a.sensor)
        || b.value! - a.value! || a.sensor.id.localeCompare(b.sensor.id))[0] ?? null;
  }
}
