// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  interface NvidiaSample {
    readonly pci: string; readonly name: string; readonly usage: number | null; readonly memoryUsed: number | null;
    readonly memoryTotal: number | null; readonly temperature: number | null; readonly power: number | null;
    readonly coreClock: number | null; readonly memoryClock: number | null; readonly fanPercent: number | null;
  }
  interface IntelIdleSnapshot { readonly idleMs: number; readonly timeSeconds: number; }
  interface IntelTelemetryPaths { readonly actual: readonly string[]; readonly requested: readonly string[]; readonly idle: readonly string[]; }
  interface GpuHwmonValues {
    readonly temperature: number | null; readonly power: number | null; readonly fan: number | null; readonly fanPercent: number | null;
    readonly telemetry: Readonly<Record<string, TelemetryProvenance>>;
  }
  interface GpuBasicDevice { readonly card: string; readonly base: string; readonly vendor: string; readonly driver: string | null; readonly pci: string | null;
    /** Marketing name from the udev hardware database, or null when the system has none. */
    readonly model: string | null; }
  interface CachedIntelPaths { readonly paths: IntelTelemetryPaths; readonly checkedAt: number; }

  const num = (text: string | null | undefined): number | null => finiteTelemetryNumber(text ?? null);
  function parseDpmClock(text: string | null): number | null {
    if (!text) return null;
    const line = text.split(/\n/).find(item => /\*/.test(item)) ?? text.split(/\n/)[0];
    if (!line) return null;
    const match = /([0-9]+(?:\.[0-9]+)?)\s*(MHz|GHz)/i.exec(line);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value * (/GHz/i.test(match[2]) ? 1000 : 1) : null;
  }
  function vendorLabel(vendor: string): string {
    const clean = vendor.trim().toLowerCase();
    return clean === "0x1002" ? "AMD" : clean === "0x8086" ? "Intel" : clean === "0x10de" ? "NVIDIA" : clean || "GPU";
  }
  /**
   * Product name from udev's ID_MODEL_FROM_DATABASE ("GT218 [GeForce 210]").
   * The brackets hold the commercial name and the text before them the chip. A
   * trailing "(...)" is the board's subsystem: more specific when it names a GPU
   * ("Radeon R7 Graphics"), but often just the computer model ("ThinkPad T480").
   */
  export function gpuModelName(database: string | null | undefined, vendor: string): string | null {
    const text = safeText(database ?? "", "").trim();
    if (!text) return null;
    const subsystem = /\s\(([^()]+)\)$/.exec(text);
    const main = subsystem ? text.slice(0, subsystem.index).trim() : text;
    const branded = /radeon|geforce|quadro|\b[rg]tx\b|titan|tesla|firepro|\biris\b|\barc\b|\bu?hd graphics/i;
    const bracket = /\[([^\[\]]+)\]$/.exec(main);
    const model = (subsystem && branded.test(subsystem[1]) ? subsystem[1] : bracket ? bracket[1] : main).trim();
    if (!model) return null;
    const known = /^(?:AMD|Intel|NVIDIA)$/.test(vendor);
    return known && !model.toLowerCase().startsWith(vendor.toLowerCase()) ? `${vendor} ${model}` : model;
  }
  function gpuId(label: string, pci: string | null, driver: string | null, card: string): string {
    if (pci) return `${label.toLowerCase()}:${pci}`;
    return stableHardwareId("gpu", label, null, driver, card).replace(/^gpu:/, "");
  }
  /** PCI runtime PM state. Reading power/runtime_status never resumes the device. */
  export function parseRuntimeStatus(text: string | null): "active" | "suspended" | null {
    const value = (text ?? "").trim().toLowerCase();
    if (value === "suspended" || value === "suspending") return "suspended";
    if (value === "active" || value === "resuming") return "active";
    return null;
  }
  function plausiblePercent(value: number | null): number | null {
    return value !== null && value >= 0 && value <= 100 ? value : null;
  }
  function plausibleBytes(value: number | null): number | null {
    return value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  export function parseNvidiaSmi(text: string | null): readonly NvidiaSample[] {
    if (!text) return [];
    const result: NvidiaSample[] = [];
    for (const line of text.split(/\n/)) {
      if (!line.trim()) continue;
      const f = line.split(",").map(value => value.trim());
      if (f.length < 10) continue;
      const value = (index: number): number | null => /^(?:N\/A|\[Not Supported\]|)$/i.test(f[index] ?? "") ? null : num(f[index]);
      const usedMiB = value(3), totalMiB = value(4);
      result.push({ pci: normalizePciAddress(f[0]) ?? f[0].toLowerCase(), name: safeText(f[1], "NVIDIA GPU"), usage: value(2),
        memoryUsed: usedMiB === null ? null : usedMiB * 1024 ** 2, memoryTotal: totalMiB === null ? null : totalMiB * 1024 ** 2,
        temperature: value(5), power: value(6), coreClock: value(7), memoryClock: value(8), fanPercent: value(9) });
    }
    return result;
  }

  export class GpuProvider {
    private readonly intelIdle = new Map<string, IntelIdleSnapshot>();
    private readonly capabilityCache = new Map<string, Set<GpuCapability>>();
    private readonly intelPathCache = new Map<string, CachedIntelPaths>();
    /** Last awake reading per GPU id: keeps names and memory/fan kinds stable while asleep. */
    private readonly lastAwake = new Map<string, GpuDeviceMetrics>();
    private basics: readonly GpuBasicDevice[] = [];
    private basicsAt = -Infinity;
    private nvidiaCache: readonly NvidiaSample[] = [];
    private nvidiaAt = -Infinity;
    constructor(private readonly reader: SystemReader) {}
    requestRescan(): void {
      this.basicsAt = -Infinity; this.intelIdle.clear(); this.intelPathCache.clear(); this.capabilityCache.clear(); this.nvidiaAt = -Infinity;
    }

    private async discoverBasics(now: number): Promise<readonly GpuBasicDevice[]> {
      if (now - this.basicsAt < 30) return this.basics;
      const root = "/sys/class/drm";
      const cards = (await this.reader.listFileNames(root)).filter(name => /^card\d+$/.test(name))
        .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
      this.basics = await mapLimit(cards, 2, async card => {
        const base = `${root}/${card}/device`;
        const [vendorText, uevent, driverLink, deviceLink] = await Promise.all([
          this.reader.readText(`${base}/vendor`), this.reader.readText(`${base}/uevent`),
          this.reader.readLink(`${base}/driver`), this.reader.readLink(base)
        ]);
        const values = parseKeyValueLines(uevent);
        const vendor = (vendorText ?? "").trim().toLowerCase();
        const driver = values.get("DRIVER") ?? pathBasename(driverLink);
        const pci = normalizePciAddress(values.get("PCI_SLOT_NAME") ?? null) ?? normalizePciAddress(deviceLink);
        // udev already resolved the PCI ids against hwdb: one tiny world-readable
        // file per card, and no device access (a sleeping GPU stays asleep).
        const udev = pci ? parseKeyValueLines(await this.reader.readText(`/run/udev/data/+pci:${pci}`)) : null;
        const model = gpuModelName(udev?.get("E:ID_MODEL_FROM_DATABASE"), vendorLabel(vendor));
        return { card, base, vendor, driver, pci, model };
      });
      // Two identical cards still need telling apart.
      this.basics = this.basics.map(item => item.model !== null
        && this.basics.filter(other => other.model === item.model).length > 1 ? { ...item, model: `${item.model} (${item.card})` } : item);
      this.basicsAt = now;
      return this.basics;
    }

    private intelActivity(key: string, idleMs: number, now: number): number | null {
      if (!Number.isFinite(idleMs) || idleMs < 0) return null;
      const previous = this.intelIdle.get(key);
      this.intelIdle.set(key, { idleMs, timeSeconds: now });
      if (!previous || now <= previous.timeSeconds || idleMs < previous.idleMs) return null;
      const elapsedMs = (now - previous.timeSeconds) * 1000;
      if (elapsedMs <= 0) return null;
      const idleDelta = idleMs - previous.idleMs;
      const active = 100 * (1 - idleDelta / elapsedMs);
      return Math.max(0, Math.min(100, active));
    }

    private async intelTelemetryPaths(cardBase: string, base: string): Promise<IntelTelemetryPaths> {
      const now = this.reader.monotonicSeconds();
      const key = `${cardBase}|${base}`;
      const cached = this.intelPathCache.get(key);
      if (cached && now - cached.checkedAt < 60) return cached.paths;
      const actual: string[] = [], requested: string[] = [], idle: string[] = [];
      const addI915Gt = (gt: string): void => {
        actual.push(`${cardBase}/gt/${gt}/rps_act_freq_mhz`);
        requested.push(`${cardBase}/gt/${gt}/rps_cur_freq_mhz`);
        idle.push(`${cardBase}/gt/${gt}/rc6_residency_ms`);
      };
      const gtNames = (await this.reader.listFileNames(`${cardBase}/gt`)).filter(name => /^gt\d+$/.test(name));
      for (const gt of gtNames) addI915Gt(gt);
      // Keep gt0 as a compatibility probe even when directory enumeration is unavailable/restricted.
      if (!gtNames.includes("gt0")) addI915Gt("gt0");

      const tiles = (await this.reader.listFileNames(base)).filter(name => /^tile\d+$/.test(name));
      const tileNames = tiles.length ? tiles : ["tile0"];
      for (const tile of tileNames) {
        const dynamicGts = (await this.reader.listFileNames(`${base}/${tile}`)).filter(name => /^gt\d+$/.test(name));
        const gts = dynamicGts.length ? dynamicGts : ["gt0"];
        for (const gt of gts) {
          actual.push(`${base}/${tile}/${gt}/freq0/act_freq`);
          requested.push(`${base}/${tile}/${gt}/freq0/cur_freq`);
          idle.push(`${base}/${tile}/${gt}/gtidle/idle_residency_ms`);
        }
      }
      actual.push(`${cardBase}/gt_act_freq_mhz`, `${base}/gt_act_freq_mhz`);
      requested.push(`${cardBase}/gt_cur_freq_mhz`, `${base}/gt_cur_freq_mhz`);
      // Legacy i915 root RC6 is a fallback if per-GT residency is absent.
      idle.push(`${cardBase}/power/rc6_residency_ms`);
      const paths = { actual: uniqueStrings(actual), requested: uniqueStrings(requested), idle: uniqueStrings(idle) };
      this.intelPathCache.set(key, { paths, checkedAt: now });
      return paths;
    }

    private async intelSummary(card: string, cardBase: string, base: string): Promise<{
      actual: ResolvedTelemetryNumber | null; requested: ResolvedTelemetryNumber | null; activity: number | null; activitySource: TelemetryProvenance | null;
    }> {
      const paths = await this.intelTelemetryPaths(cardBase, base);
      const [actualValues, requestedValues, idleValues] = await Promise.all([
        readTelemetryNumbers(this.reader, paths.actual.map(path => ({ path, min: 0, max: 100_000, quality: "direct" as TelemetryQuality, source: path }))),
        readTelemetryNumbers(this.reader, paths.requested.map(path => ({ path, min: 0, max: 100_000, quality: "direct" as TelemetryQuality, source: path }))),
        readTelemetryNumbers(this.reader, paths.idle.map(path => ({ path, min: 0, max: Number.MAX_SAFE_INTEGER, quality: "derived" as TelemetryQuality, source: path })))
      ]);
      const preferSpecific = <T extends ResolvedTelemetryNumber>(values: readonly T[]): readonly T[] => {
        const specific = values.filter(value => /\/(?:gt\/gt\d+|tile\d+\/gt\d+)\//.test(value.provenance.source));
        return specific.length ? specific : values;
      };
      const chooseClock = (values: readonly ResolvedTelemetryNumber[]): ResolvedTelemetryNumber | null => {
        const selected = preferSpecific(values);
        if (!selected.length) return null;
        // A device can expose several GT/tile clocks. A single summary metric uses the
        // highest active/requested value rather than pretending one GT represents all.
        return selected.reduce((best, item) => item.value > best.value ? item : best);
      };
      const idleSelected = preferSpecific(idleValues);
      const activities = idleSelected.map(item => ({ value: this.intelActivity(`${card}:${item.provenance.source}`, item.value, item.time), source: item.provenance }))
        .filter((item): item is { value: number; source: TelemetryProvenance } => item.value !== null);
      const activity = activities.length ? activities.reduce((sum, item) => sum + item.value, 0) / activities.length : null;
      return { actual: chooseClock(actualValues), requested: chooseClock(requestedValues), activity,
        activitySource: activities.length ? { source: activities.map(item => item.source.source).join(" + "), quality: "derived" } : null };
    }

    private async hwmonValues(base: string): Promise<GpuHwmonValues> {
      const hwmons = await this.reader.listFileNames(`${base}/hwmon`);
      const telemetry: Record<string, TelemetryProvenance> = {};
      type TempCandidate = { value: number; score: number; source: string };
      const temperatures: TempCandidate[] = [];
      let power: number | null = null, fan: number | null = null, fanPercent: number | null = null;
      for (const name of hwmons) {
        const hw = `${base}/hwmon/${name}`;
        const listed = await this.reader.listFileNames(hw);
        // Some sysfs views/drivers permit reading known attributes even when directory
        // enumeration is restricted. Probe a small ABI-standard fallback set as well.
        const files = uniqueStrings([...listed, "temp1_input", "temp2_input", "power1_average", "power1_input", "fan1_input", "pwm1"]);
        const inputs = files.map(file => ({ file, parsed: sensorMeasurementFromName(file) }))
          .filter((entry): entry is { file: string; parsed: HwmonMeasurementName } => entry.parsed !== null)
          .sort((a, b) => {
            if (a.parsed.kind !== "power" || b.parsed.kind !== "power") return 0;
            return (a.parsed.item === "input" ? 0 : 1) - (b.parsed.item === "input" ? 0 : 1);
          });
        for (const entry of inputs) {
          const parsed = entry.parsed;
          if (parsed.item !== "input" && parsed.kind !== "power") continue;
          const stem = `${parsed.prefix}${parsed.index}`;
          const raw = await this.reader.readText(`${hw}/${entry.file}`);
          const value = raw === null ? null : parseHwmonValue(parsed.kind, raw);
          if (value === null) continue;
          if (parsed.kind === "temperature") {
            const label = safeText((await this.reader.readText(`${hw}/${stem}_label`)) ?? "", stem).toLowerCase();
            const score = /(?:edge|gpu|package)/.test(label) ? 100 : /(?:junction|hotspot)/.test(label) ? 80 : /(?:mem|memory)/.test(label) ? 30 : 50;
            temperatures.push({ value, score, source: `${hw}/${entry.file}` });
          } else if (parsed.kind === "power" && power === null) {
            power = value; telemetry.power = { source: `${hw}/${entry.file}`, quality: "direct" };
          } else if (parsed.kind === "fan" && fan === null) {
            fan = value; telemetry.fan = { source: `${hw}/${entry.file}`, quality: "direct" };
          }
        }
        if (fanPercent === null) {
          const pwmNames = files.filter(file => /^pwm\d+$/.test(file)).sort();
          for (const pwm of pwmNames) {
            const raw = integer(await this.reader.readText(`${hw}/${pwm}`));
            if (raw !== null && raw >= 0 && raw <= 255) {
              fanPercent = raw / 255 * 100; telemetry["fan.percent"] = { source: `${hw}/${pwm}`, quality: "direct" }; break;
            }
          }
        }
      }
      temperatures.sort((a, b) => b.score - a.score);
      const temperature = temperatures[0]?.value ?? null;
      if (temperatures[0]) telemetry.temperature = { source: temperatures[0].source, quality: "direct" };
      return { temperature, power, fan, fanPercent, telemetry };
    }

    /** Driver-reported name, then the last known one, then udev's, then "Vendor cardN". */
    private deviceName(id: string, driverName: string | undefined, basic: GpuBasicDevice): string {
      const generic = `${vendorLabel(basic.vendor)} ${basic.card}`, last = this.lastAwake.get(id)?.name;
      return driverName ?? (last && last !== generic ? last : null) ?? basic.model ?? generic;
    }

    /** A sleeping GPU keeps its identity and previously discovered capabilities
     * (so rows do not disappear) but none of its telemetry files are touched. */
    private suspendedDevice(basic: GpuBasicDevice): GpuDeviceMetrics {
      const { card, vendor, driver, pci } = basic;
      const label = vendorLabel(vendor);
      const id = gpuId(label, pci, driver, card);
      // Residency counters do not describe the suspended interval; restart the delta.
      for (const key of Array.from(this.intelIdle.keys())) if (key.startsWith(`${card}:`)) this.intelIdle.delete(key);
      const last = this.lastAwake.get(id);
      // A manual rescan clears capabilities; do not drop rows just because the GPU sleeps.
      const caps = this.capabilityCache.get(id) ?? new Set<GpuCapability>(last?.capabilities ?? []);
      this.capabilityCache.set(id, caps);
      const nvName = this.nvidiaCache.find(item => normalizePciAddress(item.pci) === pci)?.name;
      return { id, card, vendor: label, driver, pciAddress: pci, name: this.deviceName(id, nvName, basic),
        usagePercent: null, memoryUsedBytes: null, memoryTotalBytes: null, memoryUsagePercent: null, memoryKind: last?.memoryKind ?? null,
        sharedMemoryUsedBytes: null, sharedMemoryTotalBytes: null, coreClockMHz: null, requestedCoreClockMHz: null, memoryClockMHz: null,
        temperatureCelsius: null, powerWatts: null, fanRpm: null, fanPercent: null, fanPercentKind: last?.fanPercentKind ?? null,
        capabilities: Array.from(caps).sort(), telemetry: last?.telemetry ?? {}, runtimeStatus: "suspended" };
    }

    async sample(): Promise<GpuMetrics | null> {
      const root = "/sys/class/drm";
      const now = this.reader.monotonicSeconds();
      const basics = await this.discoverBasics(now);
      // Probing a runtime-suspended discrete GPU (amdgpu sysfs, hwmon, nvidia-smi)
      // wakes it and keeps it powered, which drains hybrid-graphics laptops.
      const runtime = new Map<string, "active" | "suspended" | null>();
      await Promise.all(basics.map(async item =>
        runtime.set(item.card, parseRuntimeStatus(await this.reader.readText(`${item.base}/power/runtime_status`)))));
      const hasNvidia = basics.some(item => (item.vendor === "0x10de" || item.driver === "nvidia") && runtime.get(item.card) !== "suspended");
      let nvidia: readonly NvidiaSample[] = [];
      if (hasNvidia && this.reader.runCommand) {
        if (now - this.nvidiaAt < 4) nvidia = this.nvidiaCache;
        else {
          nvidia = parseNvidiaSmi(await this.reader.runCommand([
            "nvidia-smi", "--query-gpu=pci.bus_id,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,clocks.gr,clocks.mem,fan.speed",
            "--format=csv,noheader,nounits"]));
          this.nvidiaCache = nvidia; this.nvidiaAt = now;
        }
      }

      const devices = await mapLimit(basics, 2, async basic => {
        const { card, base, vendor, driver, pci } = basic;
        const cardBase = `${root}/${card}`;
        const runtimeStatus = runtime.get(card) ?? null;
        if (runtimeStatus === "suspended") return this.suspendedDevice(basic);
        const isIntel = vendor === "0x8086" || driver === "i915" || driver === "xe";
        const isAmd = vendor === "0x1002" || driver === "amdgpu";
        const isNvidia = vendor === "0x10de" || driver === "nvidia";
        const readIf = (condition: boolean, path: string): Promise<string | null> =>
          condition ? this.reader.readText(path) : Promise.resolve(null);
        const [busyText, memBusyText, vramUsedText, vramTotalText, gttUsedText, gttTotalText, sclk, mclk, hw, intel] = await Promise.all([
          readIf(!isIntel && !isNvidia, `${base}/gpu_busy_percent`), readIf(isAmd, `${base}/mem_busy_percent`),
          readIf(isAmd, `${base}/mem_info_vram_used`), readIf(isAmd, `${base}/mem_info_vram_total`),
          readIf(isAmd, `${base}/mem_info_gtt_used`), readIf(isAmd, `${base}/mem_info_gtt_total`),
          readIf(isAmd, `${base}/pp_dpm_sclk`), readIf(isAmd, `${base}/pp_dpm_mclk`),
          this.hwmonValues(base), isIntel ? this.intelSummary(card, cardBase, base) : Promise.resolve(null)
        ]);
        const nv = nvidia.find(item => normalizePciAddress(item.pci) === pci) ?? null;
        const telemetry: Record<string, TelemetryProvenance> = { ...hw.telemetry };
        let usagePercent: number | null = null;
        if (nv?.usage !== null && nv?.usage !== undefined) { usagePercent = plausiblePercent(nv.usage); telemetry.usage = { source: "nvidia-smi", quality: "direct" }; }
        else {
          const busy = plausiblePercent(num(busyText));
          if (busy !== null) { usagePercent = busy; telemetry.usage = { source: `${base}/gpu_busy_percent`, quality: "direct" }; }
          else if (intel?.activity !== null && intel?.activity !== undefined) { usagePercent = intel.activity; if (intel.activitySource) telemetry.usage = intel.activitySource; }
        }
        const vramUsed = plausibleBytes(num(vramUsedText)), vramTotal = plausibleBytes(num(vramTotalText));
        const gttUsed = plausibleBytes(num(gttUsedText)), gttTotal = plausibleBytes(num(gttTotalText));
        let memoryUsedBytes = nv?.memoryUsed ?? vramUsed;
        let memoryTotalBytes = nv?.memoryTotal ?? vramTotal;
        let memoryKind: "vram" | "gtt" | "shared" | null = memoryTotalBytes !== null && memoryTotalBytes > 0 ? "vram" : null;
        if (nv) { memoryKind = "vram"; telemetry.memory = { source: "nvidia-smi", quality: "direct" }; }
        else if (vramTotal !== null && vramTotal > 0) telemetry.memory = { source: `${base}/mem_info_vram_*`, quality: "direct" };
        else if (gttTotal !== null && gttTotal > 0) {
          memoryUsedBytes = gttUsed; memoryTotalBytes = gttTotal; memoryKind = "gtt";
          telemetry.memory = { source: `${base}/mem_info_gtt_*`, quality: "direct" };
        }
        const memoryUsagePercent = plausiblePercent(num(memBusyText));
        if (memoryUsagePercent !== null) telemetry["memory.usage"] = { source: `${base}/mem_busy_percent`, quality: "direct" };

        const amdCoreClock = parseDpmClock(sclk), amdMemoryClock = parseDpmClock(mclk);
        let coreClockMHz = nv?.coreClock ?? amdCoreClock ?? intel?.actual?.value ?? null;
        let requestedCoreClockMHz = intel?.requested?.value ?? null;
        const memoryClockMHz = nv?.memoryClock ?? amdMemoryClock;
        if (nv?.coreClock !== null && nv?.coreClock !== undefined) telemetry["clock.core"] = { source: "nvidia-smi", quality: "direct" };
        else if (amdCoreClock !== null) telemetry["clock.core"] = { source: `${base}/pp_dpm_sclk`, quality: "direct" };
        else if (intel?.actual) telemetry["clock.core"] = intel.actual.provenance;
        if (intel?.requested) telemetry["clock.requested"] = intel.requested.provenance;
        if (nv?.memoryClock !== null && nv?.memoryClock !== undefined) telemetry["clock.memory"] = { source: "nvidia-smi", quality: "direct" };
        else if (amdMemoryClock !== null) telemetry["clock.memory"] = { source: `${base}/pp_dpm_mclk`, quality: "direct" };

        let temperature = nv?.temperature ?? hw.temperature;
        let power = nv?.power ?? hw.power;
        let fanPercent = nv?.fanPercent ?? hw.fanPercent;
        if (nv?.temperature !== null && nv?.temperature !== undefined) telemetry.temperature = { source: "nvidia-smi", quality: "direct" };
        if (nv?.power !== null && nv?.power !== undefined) telemetry.power = { source: "nvidia-smi", quality: "direct" };
        if (nv?.fanPercent !== null && nv?.fanPercent !== undefined) telemetry["fan.percent"] = { source: "nvidia-smi", quality: "direct" };

        // Sanity gates prevent broken firmware/sentinels from surfacing as valid data.
        if (coreClockMHz !== null && (!Number.isFinite(coreClockMHz) || coreClockMHz < 0 || coreClockMHz > 100_000)) coreClockMHz = null;
        if (requestedCoreClockMHz !== null && (!Number.isFinite(requestedCoreClockMHz) || requestedCoreClockMHz < 0 || requestedCoreClockMHz > 100_000)) requestedCoreClockMHz = null;
        if (temperature !== null && (!Number.isFinite(temperature) || temperature < -273.15 || temperature > 1000)) temperature = null;
        if (power !== null && (!Number.isFinite(power) || power < 0 || power > 100_000)) power = null;
        fanPercent = plausiblePercent(fanPercent);

        const label = vendorLabel(vendor);
        const id = gpuId(label, pci, driver, card);
        const caps = this.capabilityCache.get(id) ?? new Set<GpuCapability>();
        if (usagePercent !== null || telemetry.usage) caps.add("usage");
        if (memoryUsedBytes !== null) caps.add("memory.used");
        if (memoryTotalBytes !== null) caps.add("memory.total");
        if (memoryUsagePercent !== null) caps.add("memory.usage");
        const exposeShared = isAmd && memoryKind === "vram";
        if (exposeShared && gttUsed !== null) caps.add("memory.shared.used");
        if (exposeShared && gttTotal !== null) caps.add("memory.shared.total");
        if (coreClockMHz !== null || telemetry["clock.core"]) caps.add("clock.core");
        if (requestedCoreClockMHz !== null || telemetry["clock.requested"]) caps.add("clock.requested");
        if (memoryClockMHz !== null || telemetry["clock.memory"]) caps.add("clock.memory");
        if (temperature !== null || telemetry.temperature) caps.add("temperature");
        if (power !== null || telemetry.power) caps.add("power");
        if (hw.fan !== null || telemetry.fan) caps.add("fan.rpm");
        if (fanPercent !== null || telemetry["fan.percent"]) caps.add("fan.percent");
        this.capabilityCache.set(id, caps);
        const fanPercentKind: "speed" | "pwm" | null = nv?.fanPercent !== null && nv?.fanPercent !== undefined ? "speed"
          : hw.fanPercent !== null ? "pwm" : null;
        const device = { id, card, vendor: label, driver, pciAddress: pci,
          name: this.deviceName(id, nv?.name, basic), usagePercent, memoryUsedBytes, memoryTotalBytes,
          memoryUsagePercent, memoryKind, sharedMemoryUsedBytes: exposeShared ? gttUsed : null, sharedMemoryTotalBytes: exposeShared ? gttTotal : null,
          coreClockMHz, requestedCoreClockMHz, memoryClockMHz,
          temperatureCelsius: temperature, powerWatts: power, fanRpm: hw.fan, fanPercent, fanPercentKind,
          capabilities: Array.from(caps).sort(), telemetry, runtimeStatus } as GpuDeviceMetrics;
        this.lastAwake.set(id, device);
        return device;
      });
      const activeIds = new Set(devices.map(device => device.id));
      for (const id of Array.from(this.capabilityCache.keys())) if (!activeIds.has(id)) this.capabilityCache.delete(id);
      for (const id of Array.from(this.lastAwake.keys())) if (!activeIds.has(id)) this.lastAwake.delete(id);
      const activeCards = new Set(basics.map(item => item.card));
      for (const key of Array.from(this.intelIdle.keys())) {
        const colon = key.indexOf(":");
        const card = colon >= 0 ? key.slice(0, colon) : key;
        if (!activeCards.has(card)) this.intelIdle.delete(key);
      }
      const activeIntelKeys = new Set(basics.map(item => `${root}/${item.card}|${item.base}`));
      for (const key of Array.from(this.intelPathCache.keys())) if (!activeIntelKeys.has(key)) this.intelPathCache.delete(key);
      return devices.length ? { devices } : null;
    }
  }
}
