// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export type MetricValueKind = "percent" | "bytes" | "temperature" | "rate" | "rpm" | "iops" | "number" | "text"
    | "frequency" | "power" | "voltage" | "current" | "energy" | "duration" | "dbm" | "mbps" | "latency";
  export function compatibleMetricFormats(kind: MetricValueKind): readonly PanelMetricFormat[] {
    if (kind === "bytes") return [0, 2, 3, 4, 8, 9];
    if (kind === "percent") return [0, 1];
    if (kind === "temperature") return [0, 5];
    if (kind === "rate") return [0, 6];
    if (kind === "iops" || kind === "rpm" || kind === "number" || kind === "frequency" || kind === "power"
      || kind === "voltage" || kind === "current" || kind === "energy" || kind === "duration" || kind === "dbm"
      || kind === "mbps" || kind === "latency") return [0, 7];
    return [0];
  }
  export interface MetricSample { readonly value: number | string | null; readonly status: ReadingStatus; readonly alarm?: boolean; }
  export interface MetricDefinition {
    readonly id: string; readonly label: string; readonly shortLabel: string; readonly group: string;
    readonly icon: IconKind; readonly valueKind: MetricValueKind;
    /** A reading of exactly 0 is a power-gated idle state (e.g. Intel GT actual clock), shown as "Idle". */
    readonly zeroMeansIdle?: boolean;
    resolve(snapshot: MetricsSnapshot, options: ViewOptions): MetricSample;
  }
  const ok = (value: number | string | null, alarm = false): MetricSample => ({ value, status: value === null ? "unavailable" : "ok", alarm });
  const unavailable = (): MetricSample => ({ value: null, status: "unavailable" });

  export function cpuAverageTemperature(readings: readonly SensorReading[]): number | null {
    const eligible = readings.filter(reading => reading.sensor.kind === "temperature" && reading.status === "ok"
      && reading.value !== null && cpuTemperatureScore(reading.sensor) >= 0);
    if (!eligible.length) return null;
    const coreLike = eligible.filter(reading => /(?:^|\b)(?:core\s*\d+|tccd\s*\d+|ccd\s*\d+)(?:\b|$)/i.test(reading.sensor.label));
    // Prefer averaging per-core/CCD readings. If a driver exposes only one CPU
    // temperature (common on laptops/APUs), the mean of that one reading is
    // still useful. Package/Tdie/Tctl are the final CPU-only fallback.
    const nonPackage = eligible.filter(reading => !/(?:package|tdie|tctl|die)/i.test(reading.sensor.label));
    const primary = pickPrimaryTemperature(eligible, "auto");
    const candidates = coreLike.length ? coreLike : nonPackage.length ? nonPackage : primary ? [primary] : [];
    if (!candidates.length) return null;
    return candidates.reduce((sum, reading) => sum + reading.value!, 0) / candidates.length;
  }

  export function cpuAverageTemperatureAlarm(readings: readonly SensorReading[]): boolean {
    return readings.some(reading => reading.sensor.kind === "temperature" && reading.status === "ok" && reading.value !== null
      && cpuTemperatureScore(reading.sensor) >= 0 && reading.alarm);
  }

  function sensorMetricId(sensorId: string): string { return `sensor:${sensorId}`; }
  export function metricIdForSensor(sensorId: string): string { return sensorMetricId(sensorId); }
  export function metricIdForCpuCore(coreId: string): string { return `cpu.core.${coreId}.usage`; }
  export function metricIdForCpuCoreFrequency(coreId: string): string { return `cpu.core.${coreId}.frequency`; }
  export function metricIdForNetworkInterface(name: string, suffix: "download" | "upload" | "received" | "sent" | "speed" | "signal" | "quality"): string {
    return `network.iface.${encodeURIComponent(name)}.${suffix}`;
  }
  export function metricIdForStorageMount(path: string, suffix: "usage" | "used" | "free" | "total"): string {
    return `storage.mount.${encodeURIComponent(path)}.${suffix}`;
  }
  /**
   * Readable name for a block device. Device-mapper nodes say nothing by
   * themselves ("dm-0"), and an unlocked LUKS volume is called "luks-<uuid>":
   * prefer where it is mounted, then a human mapper name ("vg-root").
   */
  export function storageDeviceTitle(device: DiskDeviceMetrics, storage: StorageMetrics | null, i18n: I18n): string {
    if (!/^dm-\d+$/.test(device.name)) return device.displayName || device.name;
    const mapper = device.displayName ?? "";
    if (mapper && !/^luks-[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(mapper)) return `${mapper} (${device.name})`;
    const mounted = (storage?.mounts ?? [])
      // btrfs mounts have no block device number, only the mapper name.
      .filter(mount => mount.deviceName === device.name || (mapper !== "" && mount.deviceName === mapper))
      .map(mount => mount.path).sort((a, b) => a.length - b.length)[0];
    const removable = mounted ? /^(?:\/run)?\/media\/[^/]+\/(.+)$/.exec(mounted) : null;
    const title = removable ? removable[1] : mounted ?? (mapper ? i18n.tr("Encrypted volume") : "");
    return title ? `${title} (${device.name})` : device.name;
  }
  export function metricIdForStorageDevice(name: string, suffix: string): string { return `storage.device.${encodeURIComponent(name)}.${suffix}`; }
  export function metricIdForGpu(id: string, suffix: string): string { return `gpu.${encodeURIComponent(id)}.${suffix}`; }
  export function metricIdForBattery(id: string, suffix: string): string { return `battery.${encodeURIComponent(id)}.${suffix}`; }
  export function metricIdForPowerDomain(id: string, suffix: "power" | "energy"): string { return `powercap.${encodeURIComponent(id)}.${suffix}`; }

  function sensorValueKind(sensor: SensorDefinition): MetricValueKind {
    return sensor.kind === "temperature" ? "temperature" : sensor.kind === "fan" ? "rpm" : sensor.kind === "voltage" ? "voltage"
      : sensor.kind === "current" ? "current" : sensor.kind === "power" ? "power" : sensor.kind === "energy" ? "energy"
        : sensor.kind === "humidity" ? "percent" : "frequency";
  }
  function sensorIcon(sensor: SensorDefinition): IconKind {
    return sensor.kind === "fan" ? "fan" : sensor.kind === "power" || sensor.kind === "energy" ? "power"
      : sensor.kind === "temperature" ? hardwareIcon(sensor.group) : "hardware";
  }

  /** Providers expose raw state; this registry turns it into stable user-selectable metrics. */
  export class MetricRegistry {
    private readonly definitions = new Map<string, MetricDefinition>();
    private readonly migrations = new Map<string, string>();
    private structureSignature = "";
    private changes = 0;
    /** Changes whenever metrics are added, removed or renamed. */
    get revision(): number { return this.changes; }
    update(snapshot: MetricsSnapshot, options: ViewOptions, i18n: I18n): void {
      const signature = JSON.stringify([
        i18n.tr("Processor"),
        (snapshot.cpu?.cores ?? []).map(core => [core.id, core.label]),
        (snapshot.storage?.mounts ?? []).map(mount => mount.path),
        (snapshot.storage?.devices ?? []).map(device => [device.stableId, device.name, storageDeviceTitle(device, snapshot.storage, i18n)]),
        (snapshot.network?.interfaces ?? []).map(iface => [iface.name, Boolean(iface.wireless), Boolean(iface.speedCapable), Boolean(iface.wirelessQualityEstimated)]),
        snapshot.network?.selected ?? [],
        (snapshot.powercap?.domains ?? []).map(domain => [domain.id, domain.name]),
        (snapshot.gpu?.devices ?? []).map(gpu => [gpu.id, gpu.name, gpu.memoryKind, gpu.fanPercentKind, gpu.capabilities ?? [],
          gpu.telemetry?.usage?.quality ?? null, gpu.telemetry?.usage?.source ?? null]),
        (snapshot.battery?.batteries ?? []).map(battery => [battery.id, battery.model, battery.name, battery.capabilities ?? []]),
        snapshot.hardware.sensors.map(reading => [reading.sensor.id, reading.sensor.group, reading.sensor.label, reading.sensor.kind])
      ]);
      if (signature === this.structureSignature) return;
      this.structureSignature = signature;
      this.changes++;
      this.migrations.clear();
      const defs: MetricDefinition[] = [];
      const text = (en: string): string => i18n.tr(en);
      const add = (definition: MetricDefinition): void => { defs.push(definition); };
      const migrate = (legacy: string, current: string): void => { if (legacy !== current && !this.migrations.has(legacy)) this.migrations.set(legacy, current); };

      add({ id: "cpu.total.usage", label: text("Total CPU - usage"), shortLabel: "CPU", group: text("Processor"), icon: "cpu", valueKind: "percent", resolve: s => ok(s.cpu?.percent ?? null) });
      add({ id: "cpu.frequency.average", label: text("CPU - logical CPU average frequency"), shortLabel: text("CPU MHz"), group: text("Processor"), icon: "cpu", valueKind: "frequency", resolve: s => ok(s.cpu?.frequencyAverageMHz ?? null) });
      const packagePowerCapable = (snapshot.powercap?.domains ?? []).some(domain => /(?:^|\b)(?:package|pkg)(?:[-_\s]*\d+)?(?:\b|$)/i.test(domain.name));
      if (packagePowerCapable)
        add({ id: "cpu.power.package", label: text("CPU - package power"), shortLabel: "CPU W", group: text("Processor"), icon: "power", valueKind: "power", resolve: s => ok(s.powercap?.packagePowerWatts ?? null) });
      add({ id: "cpu.load.1", label: text("Load average - 1 min"), shortLabel: text("Load 1"), group: text("Processor"), icon: "cpu", valueKind: "number", resolve: s => ok(s.cpu?.load1 ?? null) });
      add({ id: "cpu.load.5", label: text("Load average - 5 min"), shortLabel: text("Load 5"), group: text("Processor"), icon: "cpu", valueKind: "number", resolve: s => ok(s.cpu?.load5 ?? null) });
      add({ id: "cpu.load.15", label: text("Load average - 15 min"), shortLabel: text("Load 15"), group: text("Processor"), icon: "cpu", valueKind: "number", resolve: s => ok(s.cpu?.load15 ?? null) });
      add({ id: "system.uptime", label: text("System - uptime"), shortLabel: text("Uptime"), group: text("System"), icon: "hardware", valueKind: "duration", resolve: s => ok(s.cpu?.uptimeSeconds ?? null) });
      for (const core of snapshot.cpu?.cores ?? []) {
        const id = core.id;
        add({ id: metricIdForCpuCore(id), label: i18n.format("%s - usage", core.label), shortLabel: core.label.replace(/\s+/g, ""), group: text("Processor"), icon: "cpu", valueKind: "percent", resolve: s => ok(s.cpu?.cores.find(item => item.id === id)?.percent ?? null) });
        add({ id: metricIdForCpuCoreFrequency(id), label: i18n.format("%s - frequency", core.label), shortLabel: `${core.label.replace(/\s+/g, "")} MHz`, group: text("Processor"), icon: "cpu", valueKind: "frequency",
          resolve: s => ok(s.cpu?.cores.find(item => item.id === id)?.frequencyMHz ?? null) });
      }

      add({ id: "temperature.selected", label: text("Selected temperature"), shortLabel: "TEMP", group: text("Temperature"), icon: "temperature", valueKind: "temperature",
        resolve: (s, o) => {
          const reading = pickPrimaryTemperature(s.hardware.sensors, o.temperatureSensor);
          return reading ? { value: reading.status === "ok" ? reading.value : null, status: reading.status, alarm: reading.alarm } : unavailable();
        } });
      add({ id: "temperature.cpu.primary", label: text("CPU - primary temperature"), shortLabel: "CPU TEMP", group: text("Temperature"), icon: "temperature", valueKind: "temperature",
        resolve: s => {
          const reading = pickPrimaryTemperature(s.hardware.sensors, "auto");
          return reading ? { value: reading.status === "ok" ? reading.value : null, status: reading.status, alarm: reading.alarm } : unavailable();
        } });
      add({ id: "temperature.cpu.average", label: text("CPU - average temperature"), shortLabel: "CPU AVG", group: text("Temperature"), icon: "temperature", valueKind: "temperature", resolve: s => ok(cpuAverageTemperature(s.hardware.sensors), cpuAverageTemperatureAlarm(s.hardware.sensors)) });

      add({ id: "memory.used.percent", label: text("RAM usage (%)"), shortLabel: "RAM", group: text("Memory"), icon: "memory", valueKind: "percent", resolve: s => ok(s.memory?.percent ?? null) });
      add({ id: "memory.used.bytes", label: text("RAM used"), shortLabel: text("RAM used"), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.usedBytes ?? null) });
      add({ id: "memory.total.bytes", label: text("RAM total"), shortLabel: text("RAM total"), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.totalBytes ?? null) });
      add({ id: "memory.available.bytes", label: text("RAM available"), shortLabel: text("RAM avail."), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.availableBytes ?? null) });
      add({ id: "memory.used-total", label: text("RAM used / total"), shortLabel: "RAM", group: text("Memory"), icon: "memory", valueKind: "text", resolve: s => s.memory ? ok(`${formatBytes(s.memory.usedBytes)}/${formatBytes(s.memory.totalBytes)}`) : unavailable() });
      add({ id: "swap.used.bytes", label: text("Swap - used"), shortLabel: "Swap", group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.swapUsedBytes ?? null) });
      add({ id: "swap.total.bytes", label: text("Swap - total"), shortLabel: text("Swap total"), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.swapTotalBytes ?? null) });

      add({ id: "storage.root.used.percent", label: text("Usage of / (%)"), shortLabel: text("DISK"), group: text("Storage"), icon: "storage", valueKind: "percent", resolve: s => ok(s.storage?.root?.usedPercent ?? null) });
      add({ id: "storage.root.used.bytes", label: text("Used on /"), shortLabel: text("Used"), group: text("Storage"), icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.root?.usedBytes ?? null) });
      add({ id: "storage.root.free.bytes", label: text("Free on /"), shortLabel: text("Free"), group: text("Storage"), icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.root?.freeBytes ?? null) });
      add({ id: "storage.root.total.bytes", label: text("Size of /"), shortLabel: text("Total"), group: text("Storage"), icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.root?.totalBytes ?? null) });
      add({ id: "storage.root.read.rate", label: text("Root disk - read"), shortLabel: text("Read"), group: text("Storage"), icon: "storage", valueKind: "rate", resolve: s => ok(s.storage?.root?.readBytesPerSecond ?? null) });
      add({ id: "storage.root.write.rate", label: text("Root disk - write"), shortLabel: text("Write"), group: text("Storage"), icon: "storage", valueKind: "rate", resolve: s => ok(s.storage?.root?.writeBytesPerSecond ?? null) });
      add({ id: "storage.root.read.iops", label: text("Root disk - reads per second"), shortLabel: "R IOPS", group: text("Storage"), icon: "storage", valueKind: "iops", resolve: s => ok(s.storage?.root?.readsPerSecond ?? null) });
      add({ id: "storage.root.write.iops", label: text("Root disk - writes per second"), shortLabel: "W IOPS", group: text("Storage"), icon: "storage", valueKind: "iops", resolve: s => ok(s.storage?.root?.writesPerSecond ?? null) });
      add({ id: "storage.root.utilization", label: text("Root disk - activity (%)"), shortLabel: "I/O", group: text("Storage"), icon: "storage", valueKind: "percent", resolve: s => ok(s.storage?.root?.utilizationPercent ?? null) });
      add({ id: "storage.root.read.latency", label: text("Root disk - read latency"), shortLabel: "R LAT", group: text("Storage"), icon: "storage", valueKind: "latency", resolve: s => ok(s.storage?.root?.readLatencyMs ?? null) });
      add({ id: "storage.root.write.latency", label: text("Root disk - write latency"), shortLabel: "W LAT", group: text("Storage"), icon: "storage", valueKind: "latency", resolve: s => ok(s.storage?.root?.writeLatencyMs ?? null) });
      for (const mount of snapshot.storage?.mounts ?? []) {
        const group = i18n.format("Filesystem · %s", mount.path), path = mount.path;
        add({ id: metricIdForStorageMount(path, "usage"), label: `${path} - ${text("usage")}`, shortLabel: `${path} %`, group, icon: "storage", valueKind: "percent", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.usedPercent ?? null) });
        add({ id: metricIdForStorageMount(path, "used"), label: `${path} - ${text("used")}`, shortLabel: `${path} ${text("used")}`, group, icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.usedBytes ?? null) });
        add({ id: metricIdForStorageMount(path, "free"), label: `${path} - ${text("free")}`, shortLabel: `${path} ${text("free")}`, group, icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.freeBytes ?? null) });
        add({ id: metricIdForStorageMount(path, "total"), label: `${path} - ${text("total")}`, shortLabel: `${path} ${text("total")}`, group, icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.totalBytes ?? null) });
      }
      for (const device of snapshot.storage?.devices ?? []) {
        const name = storageDeviceTitle(device, snapshot.storage, i18n), stable = device.stableId || device.name;
        const group = i18n.format("Disk · %s", name);
        for (const [suffix, label, short, kind, getter] of [
          ["read.rate", text("read"), `${name} R`, "rate", (d: DiskDeviceMetrics) => d.readBytesPerSecond],
          ["write.rate", text("write"), `${name} W`, "rate", (d: DiskDeviceMetrics) => d.writeBytesPerSecond],
          ["read.iops", text("Read IOPS"), `${name} R IOPS`, "iops", (d: DiskDeviceMetrics) => d.readsPerSecond],
          ["write.iops", text("Write IOPS"), `${name} W IOPS`, "iops", (d: DiskDeviceMetrics) => d.writesPerSecond],
          ["utilization", text("activity"), `${name} I/O`, "percent", (d: DiskDeviceMetrics) => d.utilizationPercent],
          ["read.latency", text("read latency"), `${name} R LAT`, "latency", (d: DiskDeviceMetrics) => d.readLatencyMs ?? null],
          ["write.latency", text("write latency"), `${name} W LAT`, "latency", (d: DiskDeviceMetrics) => d.writeLatencyMs ?? null]
        ] as const) {
          const currentId = metricIdForStorageDevice(stable, suffix);
          migrate(metricIdForStorageDevice(device.name, suffix), currentId);
          add({ id: currentId, label: `${name} - ${label}`, shortLabel: short, group, icon: "storage", valueKind: kind,
            resolve: s => { const d = s.storage?.devices.find(item => item.stableId === stable); return ok(d ? getter(d) : null); } });
        }
      }

      add({ id: "network.selected.download", label: text("Selected network - download"), shortLabel: "↓", group: text("Network"), icon: "download", valueKind: "rate", resolve: s => ok(s.network?.rxBytesPerSecond ?? null) });
      add({ id: "network.selected.upload", label: text("Selected network - upload"), shortLabel: "↑", group: text("Network"), icon: "upload", valueKind: "rate", resolve: s => ok(s.network?.txBytesPerSecond ?? null) });
      add({ id: "network.selected.received", label: text("Selected network - total received"), shortLabel: "RX", group: text("Network"), icon: "download", valueKind: "bytes", resolve: s => ok(s.network?.rxBytesTotal ?? null) });
      add({ id: "network.selected.sent", label: text("Selected network - total sent"), shortLabel: "TX", group: text("Network"), icon: "upload", valueKind: "bytes", resolve: s => ok(s.network?.txBytesTotal ?? null) });
      const selectedInterfaces = (snapshot.network?.selected ?? []).map(name => snapshot.network?.interfaces.find(item => item.name === name) ?? null)
        .filter((item): item is NetworkInterface => item !== null);
      // Keep the "selected network" link/signal metrics registered while ANY
      // interface can provide them: when the default route moves (cable plugged,
      // Wi-Fi off) a pinned Wi-Fi signal keeps its icon and reads unavailable,
      // instead of turning into a "missing sensor" cell.
      const anyInterface = (pick: (item: NetworkInterface) => boolean): boolean =>
        selectedInterfaces.some(pick) || (snapshot.network?.interfaces ?? []).some(pick);
      if (anyInterface(item => Boolean(item.speedCapable)))
        add({ id: "network.selected.speed", label: text("Selected network - link speed"), shortLabel: "LINK", group: text("Network"), icon: "network", valueKind: "mbps",
          resolve: s => {
            const selected = s.network?.selected;
            if (!selected || selected.length !== 1) return unavailable();
            const current = s.network?.interfaces.find(item => item.name === selected[0]);
            return current?.speedCapable ? ok(current.speedMbps ?? null) : unavailable();
          } });
      if (anyInterface(item => Boolean(item.wireless)))
        add({ id: "network.selected.signal", label: text("Selected network - Wi-Fi signal"), shortLabel: "Wi-Fi", group: text("Network"), icon: "wifi", valueKind: "dbm",
          resolve: s => {
            const selected = s.network?.selected;
            if (!selected || selected.length !== 1) return unavailable();
            const current = s.network?.interfaces.find(item => item.name === selected[0]);
            return current?.wireless ? ok(current.wirelessSignalDbm ?? null) : unavailable();
          } });
      for (const iface of snapshot.network?.interfaces ?? []) {
        const name = iface.name, group = i18n.format("Network · %s", name);
        add({ id: metricIdForNetworkInterface(name, "download"), label: `${name} - ${text("download")}`, shortLabel: `${name} ↓`, group, icon: "download", valueKind: "rate", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.rxBytesPerSecond ?? null) });
        add({ id: metricIdForNetworkInterface(name, "upload"), label: `${name} - ${text("upload")}`, shortLabel: `${name} ↑`, group, icon: "upload", valueKind: "rate", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.txBytesPerSecond ?? null) });
        add({ id: metricIdForNetworkInterface(name, "received"), label: `${name} - ${text("total received")}`, shortLabel: `${name} RX`, group, icon: "download", valueKind: "bytes", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.rxBytes ?? null) });
        add({ id: metricIdForNetworkInterface(name, "sent"), label: `${name} - ${text("total sent")}`, shortLabel: `${name} TX`, group, icon: "upload", valueKind: "bytes", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.txBytes ?? null) });
        if (iface.speedCapable) add({ id: metricIdForNetworkInterface(name, "speed"), label: `${name} - ${text("link speed")}`, shortLabel: `${name} LINK`, group, icon: "network", valueKind: "mbps", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.speedMbps ?? null) });
        if (iface.wireless) {
          const qualityLabel = iface.wirelessQualityEstimated ? text("Wi-Fi quality (estimate)") : text("Wi-Fi quality");
          add({ id: metricIdForNetworkInterface(name, "signal"), label: `${name} - ${text("Wi-Fi signal")}`, shortLabel: `${name} dBm`, group, icon: "wifi", valueKind: "dbm", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.wirelessSignalDbm ?? null) });
          add({ id: metricIdForNetworkInterface(name, "quality"), label: `${name} - ${qualityLabel}`, shortLabel: `${name} Wi-Fi`, group, icon: "wifi", valueKind: "percent", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.wirelessQualityPercent ?? null) });
        }
      }

      for (const domain of snapshot.powercap?.domains ?? []) {
        const id = domain.id, group = i18n.format("Power · %s", domain.name);
        const get = (s: MetricsSnapshot): PowerDomainMetrics | null => s.powercap?.domains.find(item => item.id === id) ?? null;
        add({ id: metricIdForPowerDomain(id, "power"), label: `${domain.name} - ${text("power")}`, shortLabel: `${domain.name} W`, group, icon: "power", valueKind: "power", resolve: s => ok(get(s)?.powerWatts ?? null) });
        add({ id: metricIdForPowerDomain(id, "energy"), label: `${domain.name} - ${text("accumulated energy")}`, shortLabel: `${domain.name} J`, group, icon: "power", valueKind: "energy", resolve: s => ok(get(s)?.energyJoules ?? null) });
      }

      for (const gpu of snapshot.gpu?.devices ?? []) {
        const id = gpu.id, group = `GPU · ${gpu.name}`;
        const get = (s: MetricsSnapshot): GpuDeviceMetrics | null => s.gpu?.devices.find(item => item.id === id) ?? null;
        const gpuValue = (s: MetricsSnapshot, value: number | null | undefined): MetricSample =>
          get(s)?.runtimeStatus === "suspended" ? { value: null, status: "suspended" } : ok(value ?? null);
        const caps = new Set<GpuCapability>(gpu.capabilities ?? [
          ...(gpu.usagePercent !== null ? ["usage" as GpuCapability] : []),
          ...(gpu.memoryUsedBytes !== null ? ["memory.used" as GpuCapability] : []), ...(gpu.memoryTotalBytes !== null ? ["memory.total" as GpuCapability] : []),
          ...(gpu.coreClockMHz !== null ? ["clock.core" as GpuCapability] : []), ...(gpu.memoryClockMHz !== null ? ["clock.memory" as GpuCapability] : []),
          ...(gpu.temperatureCelsius !== null ? ["temperature" as GpuCapability] : []), ...(gpu.powerWatts !== null ? ["power" as GpuCapability] : []),
          ...(gpu.fanRpm !== null ? ["fan.rpm" as GpuCapability] : []), ...(gpu.fanPercent !== null ? ["fan.percent" as GpuCapability] : [])
        ]);
        const memoryName = gpu.memoryKind === "gtt" ? "GTT" : gpu.memoryKind === "shared" ? text("Shared memory") : "VRAM";
        const addGpu = (suffix: GpuCapability, definition: Omit<MetricDefinition, "id">): void => {
          if (!caps.has(suffix)) return;
          const currentId = metricIdForGpu(id, suffix);
          const short = shortPciAddress(gpu.pciAddress);
          if (short && gpu.pciAddress && id.endsWith(gpu.pciAddress)) {
            const legacyHardwareId = `${id.slice(0, -gpu.pciAddress.length)}${short}`;
            migrate(metricIdForGpu(legacyHardwareId, suffix), currentId);
          }
          add({ id: currentId, ...definition });
        };
        const derivedUsage = gpu.telemetry?.usage?.quality === "derived";
        addGpu("usage", { label: `${gpu.name} - ${derivedUsage ? text("Activity (non-idle)") : text("usage")}`, shortLabel: "GPU", group, icon: "gpu", valueKind: "percent", resolve: s => gpuValue(s, get(s)?.usagePercent) });
        addGpu("memory.used", { label: `${gpu.name} - ${memoryName} ${text("used")}`, shortLabel: memoryName, group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.memoryUsedBytes) });
        addGpu("memory.total", { label: `${gpu.name} - ${memoryName} ${text("total")}`, shortLabel: `${memoryName} ${text("total")}`, group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.memoryTotalBytes) });
        addGpu("memory.usage", { label: `${gpu.name} - ${text("memory activity")}`, shortLabel: `${memoryName} %`, group, icon: "gpu", valueKind: "percent", resolve: s => gpuValue(s, get(s)?.memoryUsagePercent) });
        addGpu("memory.shared.used", { label: `${gpu.name} - GTT ${text("used")}`, shortLabel: "GTT", group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.sharedMemoryUsedBytes) });
        addGpu("memory.shared.total", { label: `${gpu.name} - GTT ${text("total")}`, shortLabel: `GTT ${text("total")}`, group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.sharedMemoryTotalBytes) });
        addGpu("clock.core", { label: `${gpu.name} - ${text("actual clock")}`, shortLabel: "GPU MHz", group, icon: "gpu", valueKind: "frequency", zeroMeansIdle: true, resolve: s => gpuValue(s, get(s)?.coreClockMHz) });
        addGpu("clock.requested", { label: `${gpu.name} - ${text("requested clock")}`, shortLabel: "GPU req", group, icon: "gpu", valueKind: "frequency", resolve: s => gpuValue(s, get(s)?.requestedCoreClockMHz) });
        addGpu("clock.memory", { label: `${gpu.name} - ${text("memory clock")}`, shortLabel: "VRAM MHz", group, icon: "gpu", valueKind: "frequency", resolve: s => gpuValue(s, get(s)?.memoryClockMHz) });
        addGpu("temperature", { label: `${gpu.name} - ${text("temperature")}`, shortLabel: "GPU TEMP", group, icon: "gpu", valueKind: "temperature", resolve: s => gpuValue(s, get(s)?.temperatureCelsius) });
        addGpu("power", { label: `${gpu.name} - ${text("power")}`, shortLabel: "GPU W", group, icon: "power", valueKind: "power", resolve: s => gpuValue(s, get(s)?.powerWatts) });
        addGpu("fan.rpm", { label: `${gpu.name} - ${text("Fan RPM")}`, shortLabel: "GPU FAN", group, icon: "fan", valueKind: "rpm", resolve: s => gpuValue(s, get(s)?.fanRpm) });
        addGpu("fan.percent", { label: `${gpu.name} - ${gpu.fanPercentKind === "pwm" ? text("PWM / fan duty") : text("Fan")} %`, shortLabel: gpu.fanPercentKind === "pwm" ? "GPU PWM" : "GPU FAN", group, icon: "fan", valueKind: "percent", resolve: s => gpuValue(s, get(s)?.fanPercent) });
      }

      for (const battery of snapshot.battery?.batteries ?? []) {
        const id = battery.id, name = battery.model || battery.name, group = i18n.format("Battery · %s", name);
        const get = (s: MetricsSnapshot): BatteryDeviceMetrics | null => s.battery?.batteries.find(item => item.id === id) ?? null;
        const caps = new Set<BatteryCapability>(battery.capabilities ?? [
          ...(battery.capacityPercent !== null ? ["capacity" as BatteryCapability] : []), "status" as BatteryCapability,
          ...(battery.energyNowWh !== null ? ["energy.now" as BatteryCapability] : []), ...(battery.energyFullWh !== null ? ["energy.full" as BatteryCapability] : []),
          ...(battery.energyFullDesignWh !== null ? ["energy.design" as BatteryCapability] : []), ...(battery.powerWatts !== null ? ["power" as BatteryCapability] : []),
          ...(battery.healthPercent !== null ? ["health" as BatteryCapability] : []), ...(battery.cycleCount !== null ? ["cycles" as BatteryCapability] : []),
          ...(battery.timeToEmptySeconds !== null || battery.timeToFullSeconds !== null ? ["remaining" as BatteryCapability] : []),
          ...(battery.voltageVolts !== null ? ["voltage" as BatteryCapability] : []), ...(battery.currentAmps !== null ? ["current" as BatteryCapability] : [])
        ]);
        const addBattery = (suffix: BatteryCapability, definition: Omit<MetricDefinition, "id">): void => { if (caps.has(suffix)) add({ id: metricIdForBattery(id, suffix), ...definition }); };
        addBattery("capacity", { label: `${name} - ${text("charge")}`, shortLabel: "BAT", group, icon: "battery", valueKind: "percent", resolve: s => ok(get(s)?.capacityPercent ?? null) });
        addBattery("status", { label: `${name} - ${text("status")}`, shortLabel: "BAT", group, icon: "battery", valueKind: "text", resolve: s => { const value = get(s)?.status ?? null; return ok(value === null ? null : i18n.batteryStatus(value)); } });
        addBattery("energy.now", { label: `${name} - ${text("current energy")}`, shortLabel: "BAT Wh", group, icon: "battery", valueKind: "energy", resolve: s => ok(get(s)?.energyNowWh === null || get(s)?.energyNowWh === undefined ? null : get(s)!.energyNowWh! * 3600) });
        addBattery("energy.full", { label: `${name} - ${text("full energy")}`, shortLabel: `BAT ${text("full")}`, group, icon: "battery", valueKind: "energy", resolve: s => ok(get(s)?.energyFullWh === null || get(s)?.energyFullWh === undefined ? null : get(s)!.energyFullWh! * 3600) });
        addBattery("energy.design", { label: `${name} - ${text("design energy")}`, shortLabel: `BAT ${text("design")}`, group, icon: "battery", valueKind: "energy",
          resolve: s => ok(get(s)?.energyFullDesignWh === null || get(s)?.energyFullDesignWh === undefined ? null : get(s)!.energyFullDesignWh! * 3600) });
        addBattery("power", { label: `${name} - ${text("power")}`, shortLabel: "BAT W", group, icon: "power", valueKind: "power", resolve: s => ok(get(s)?.powerWatts ?? null) });
        addBattery("health", { label: `${name} - ${text("health")}`, shortLabel: `BAT ${text("health")}`, group, icon: "battery", valueKind: "percent", resolve: s => ok(get(s)?.healthPercent ?? null) });
        addBattery("cycles", { label: `${name} - ${text("cycles")}`, shortLabel: `BAT ${text("cycles")}`, group, icon: "battery", valueKind: "number", resolve: s => ok(get(s)?.cycleCount ?? null) });
        addBattery("remaining", { label: `${name} - ${text("estimated time")}`, shortLabel: `BAT ${text("time")}`, group, icon: "battery", valueKind: "duration", resolve: s => { const b = get(s); return ok(b?.timeToEmptySeconds ?? b?.timeToFullSeconds ?? null); } });
        addBattery("voltage", { label: `${name} - ${text("voltage")}`, shortLabel: "BAT V", group, icon: "battery", valueKind: "voltage", resolve: s => ok(get(s)?.voltageVolts ?? null) });
        addBattery("current", { label: `${name} - ${text("current")}`, shortLabel: "BAT A", group, icon: "battery", valueKind: "current", resolve: s => ok(get(s)?.currentAmps ?? null) });
      }

      for (const reading of snapshot.hardware.sensors) {
        const sensor = reading.sensor, id = sensor.id, sensorLabel = i18n.sensorLabel(sensor.label);
        add({ id: sensorMetricId(id), label: `${i18n.group(sensor.group)} · ${sensorLabel}`, shortLabel: sensorLabel,
          group: text("Sensors"), icon: sensorIcon(sensor), valueKind: sensorValueKind(sensor),
          resolve: s => { const current = s.hardware.sensors.find(item => item.sensor.id === id); return current ? { value: current.status === "ok" ? current.value : null, status: current.status, alarm: current.alarm } : unavailable(); } });
      }

      this.definitions.clear(); for (const definition of defs) this.definitions.set(definition.id, definition);
    }
    get(id: string): MetricDefinition | null { return this.definitions.get(id) ?? null; }
    getAll(): readonly MetricDefinition[] { return Array.from(this.definitions.values()); }
    has(id: string): boolean { return this.definitions.has(id); }
    migrationTarget(id: string): string { return this.migrations.get(id) ?? id; }
  }
}
