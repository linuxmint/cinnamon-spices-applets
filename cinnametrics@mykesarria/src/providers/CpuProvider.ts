namespace CinnaMetrics {
  interface CpuFrequencyReading { readonly mhz: number | null; readonly source: TelemetryProvenance | null; }
  interface CpuFrequencySource { readonly path: string; readonly quality: TelemetryQuality; readonly source: string; }

  export class CpuProvider {
    private previous: ReadonlyMap<string, CpuTimes> | null = null;
    private readonly frequencySources = new Map<string, CpuFrequencySource>();
    private frequencies: ReadonlyMap<string, CpuFrequencyReading> = new Map();
    private frequenciesAt = -Infinity;
    constructor(private readonly reader: SystemReader) {}

    private async readCpuFrequency(coreId: string): Promise<CpuFrequencyReading> {
      const base = `/sys/devices/system/cpu/${coreId}/cpufreq`;
      const cached = this.frequencySources.get(coreId);
      if (cached) {
        const resolved = await readFirstTelemetryNumber(this.reader, [
          { path: cached.path, scale: 1 / 1000, min: 0.001, max: 100_000, quality: cached.quality, source: cached.source }
        ]);
        if (resolved) return { mhz: resolved.value, source: resolved.provenance };
        this.frequencySources.delete(coreId);
      }
      const candidates: readonly CpuFrequencySource[] = [
        { path: `${base}/cpuinfo_cur_freq`, quality: "direct", source: "cpufreq:cpuinfo_cur_freq" },
        { path: `${base}/cpuinfo_avg_freq`, quality: "direct", source: "cpufreq:cpuinfo_avg_freq" },
        { path: `${base}/scaling_cur_freq`, quality: "fallback", source: "cpufreq:scaling_cur_freq" }
      ];
      for (const candidate of candidates) {
        const resolved = await readFirstTelemetryNumber(this.reader, [
          { path: candidate.path, scale: 1 / 1000, min: 0.001, max: 100_000, quality: candidate.quality, source: candidate.source }
        ]);
        if (!resolved) continue;
        this.frequencySources.set(coreId, candidate);
        return { mhz: resolved.value, source: resolved.provenance };
      }
      return { mhz: null, source: null };
    }

    async sample(frequenciesNeeded = true): Promise<CpuMetrics | null> {
      // Observer effect: a burst of reads wakes the cores and the governor ramps
      // them within milliseconds, so a frequency read after it reports the
      // applet's own boost (3.6 GHz on a CPU idling at 1.4 GHz). Read only
      // /proc/stat (core list) before the frequencies, and everything else later.
      const text = await this.reader.readText("/proc/stat");
      if (text === null) { this.previous = null; return null; }
      const current = parseProcStatAll(text);
      if (!current.has("cpu")) { this.previous = null; return null; }
      const previous = this.previous;
      this.previous = current;
      const last = previous?.get("cpu");
      const ids = Array.from(current.keys()).filter(id => /^cpu\d+$/.test(id))
        .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
      const active = new Set(ids);
      for (const id of Array.from(this.frequencySources.keys())) if (!active.has(id)) this.frequencySources.delete(id);
      const now = this.reader.monotonicSeconds();
      const reuse = !frequenciesNeeded && now - this.frequenciesAt < BACKGROUND_REFRESH_SECONDS && ids.every(id => this.frequencies.has(id));
      const sysfs = reuse ? ids.map(id => this.frequencies.get(id)!) : await mapLimit(ids, 6, id => this.readCpuFrequency(id));
      const [loadText, uptimeText, cpuInfo] = await Promise.all([
        this.reader.readText("/proc/loadavg"), this.reader.readText("/proc/uptime"),
        sysfs.some(item => item.mhz === null) ? this.reader.readText("/proc/cpuinfo") : Promise.resolve(null)]);
      const procFrequencies = parseCpuFrequencies(cpuInfo);
      const frequencies = new Map<string, CpuFrequencyReading>();
      const cores = ids.map((id, index) => {
        const fallback = procFrequencies.get(id) ?? null;
        const frequency: CpuFrequencyReading = sysfs[index].mhz === null && fallback !== null && Number.isFinite(fallback) && fallback > 0
          ? { mhz: fallback, source: { source: "/proc/cpuinfo", quality: "fallback" } } : sysfs[index];
        frequencies.set(id, frequency);
        return { id, label: `CPU ${id.slice(3)}`,
          percent: previous?.has(id) ? calculateCpuPercent(previous.get(id)!, current.get(id)!) : null,
          frequencyMHz: frequency.mhz, frequencySource: frequency.source } as CpuCoreMetrics;
      });
      const availableFrequencies = cores.map(core => core.frequencyMHz)
        .filter((value): value is number => value !== null && value !== undefined && Number.isFinite(value));
      if (!reuse) { this.frequencies = frequencies; this.frequenciesAt = now; }
      const load = parseLoadAverage(loadText);
      return { percent: last ? calculateCpuPercent(last, current.get("cpu")!) : null, cores,
        frequencyAverageMHz: availableFrequencies.length ? availableFrequencies.reduce((sum, value) => sum + value, 0) / availableFrequencies.length : null,
        load1: load?.one ?? null, load5: load?.five ?? null, load15: load?.fifteen ?? null,
        uptimeSeconds: parseUptimeSeconds(uptimeText) };
    }
  }
}
