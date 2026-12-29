namespace CinnaMetrics {
  const EVERYTHING: SampleDemand = { everything: true, metrics: new Set() };
  export class SensorManager {
    private readonly background = new Map<string, { readonly value: unknown; readonly at: number; readonly warm: boolean }>();
    readonly registry = new SensorRegistry();
    private readonly cpu: CpuProvider; private readonly memory: MemoryProvider;
    private readonly network: NetworkProvider; private readonly storage: StorageProvider; private readonly hwmon: HwmonProvider;
    private readonly gpu: GpuProvider; private readonly battery: BatteryProvider; private readonly powercap: PowercapProvider;
    constructor(private readonly reader: SystemReader) {
      this.cpu = new CpuProvider(reader); this.memory = new MemoryProvider(reader);
      this.network = new NetworkProvider(reader); this.storage = new StorageProvider(reader); this.hwmon = new HwmonProvider(reader, this.registry);
      this.gpu = new GpuProvider(reader); this.battery = new BatteryProvider(reader); this.powercap = new PowercapProvider(reader);
    }
    /** Reuses the last reading of something not on screen while it is recent. The
     * second reading is never skipped: it establishes the usage measured as a difference. */
    private async recent<T>(slot: string, needed: boolean, action: () => Promise<T>, mark: (value: T) => T = value => value): Promise<T> {
      const now = this.reader.monotonicSeconds(), last = this.background.get(slot);
      if (!needed && last?.warm && now - last.at < BACKGROUND_REFRESH_SECONDS) return mark(last.value as T);
      const value = await action();
      this.background.set(slot, { value, at: now, warm: last !== undefined });
      return value;
    }
    async sample(networkSelection = "auto", demand: SampleDemand = EVERYTHING): Promise<MetricsSnapshot> {
      const shown = (test: (metric: string) => boolean): boolean => demand.everything || Array.from(demand.metrics).some(test);
      const cpuTemperature = shown(metric => metric.startsWith("temperature."));
      const sensorNeeded = (sensor: SensorDefinition): boolean => demand.everything || demand.metrics.has(metricIdForSensor(sensor.id))
        || (cpuTemperature && cpuTemperatureScore(sensor) >= 0);
      const errors: string[] = [];
      const safe = async <T>(id: string, action: () => Promise<T>, fallback: T): Promise<T> => {
        try { return await action(); } catch (_) { errors.push(id); return fallback; }
      };
      // CPU goes first and alone: the other providers' reads would raise the very
      // clock frequencies it is about to measure (see CpuProvider.sample).
      const cpu = await safe("cpu", () => this.cpu.sample(shown(metric => /^cpu\..*frequency/.test(metric))), null);
      const [memory, network, storage, hardware, gpu, battery, powercap] = await Promise.all([
        safe("memory", () => this.memory.sample(), null),
        safe("network", () => this.network.sample(networkSelection), null), safe("storage", () => this.storage.sample(), null),
        safe<HardwareMetrics>("hwmon", () => this.hwmon.sample(sensorNeeded), { sensors: [] }),
        safe("gpu", () => this.recent("gpu", shown(metric => metric.startsWith("gpu.")), () => this.gpu.sample(), value => value && { ...value, reused: true }), null),
        safe("battery", () => this.recent("battery", shown(metric => metric.startsWith("battery.")), () => this.battery.sample()), null),
        safe("powercap", () => this.powercap.sample(), null)]);
      return { cpu, memory, network, storage, hardware, gpu, battery, powercap, timestamp: this.reader.monotonicSeconds(), errors };
    }
    requestRescan(): void {
      this.background.clear();
      this.hwmon.requestRescan();
      this.gpu.requestRescan();
      this.battery.requestRescan();
      this.storage.requestRescan();
      this.powercap.requestRescan();
    }
    dispose(): void { this.hwmon.dispose(); this.reader.dispose(); }
  }
}
