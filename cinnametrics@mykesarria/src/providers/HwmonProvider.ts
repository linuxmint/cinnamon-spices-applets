namespace CinnaMetrics {
  interface HwmonFileIndex {
    readonly paths: ReadonlyMap<string, string>;
    readonly names: readonly string[];
  }

  export class HwmonProvider {
    private discoveredAt = -Infinity;
    private rescanRequested = true;
    private disposed = false;
    private readonly latest = new Map<string, { readonly reading: SensorReading; readonly at: number }>();
    constructor(private readonly reader: SystemReader, private readonly registry: SensorRegistry) {}
    requestRescan(): void { this.rescanRequested = true; }
    dispose(): void { this.disposed = true; }

    async sample(needed: (sensor: SensorDefinition) => boolean = () => true): Promise<HardwareMetrics> {
      const now = this.reader.monotonicSeconds();
      if (this.rescanRequested || now - this.discoveredAt >= 60) {
        this.rescanRequested = false;
        await this.discover();
        this.discoveredAt = now;
        const known = new Set(this.registry.getByProvider("hwmon").map(sensor => sensor.id));
        for (const id of Array.from(this.latest.keys())) if (!known.has(id)) this.latest.delete(id);
      }
      if (this.disposed) return { sensors: [] };
      const sensors = await mapLimit(this.registry.getByProvider("hwmon"), 4, async sensor => {
        const last = this.latest.get(sensor.id);
        if (last && now - last.at < BACKGROUND_REFRESH_SECONDS && !needed(sensor)) return { ...last.reading, sensor, reused: true };
        const reading = await this.readSensor(sensor);
        this.latest.set(sensor.id, { reading, at: now });
        return reading;
      });
      return { sensors };
    }

    private async readSensor(sensor: SensorDefinition): Promise<SensorReading> {
      const result = (status: ReadingStatus, value: number | null = null, alarm = false): SensorReading => ({ sensor, status, value, alarm });
      if (this.disposed) return result("unavailable");
      if (sensor.runtimeStatusPath && (await this.reader.readText(sensor.runtimeStatusPath))?.trim() === "suspended") return result("suspended");
      if (sensor.enablePath) {
        const enabled = integer(await this.reader.readText(sensor.enablePath));
        if (enabled === 0) return result("disabled");
        if (enabled !== 1) return result("unavailable");
      }
      if (sensor.faultPath) {
        const fault = integer(await this.reader.readText(sensor.faultPath));
        if (fault === 1) return result("fault");
        if (fault !== 0) return result("unavailable");
      }
      const text = await this.reader.readText(sensor.sourcePath);
      if (text === null) return result("unavailable");
      const value = parseHwmonValue(sensor.kind, text);
      if (value === null) return result("invalid");
      const alarms = await mapLimit(sensor.alarmPaths, 2, path => this.reader.readText(path));
      const alarm = alarms.some(flag => integer(flag) === 1);
      return result("ok", value, alarm);
    }

    /**
     * The hwmon ABI permits attributes in the class device directory and in the
     * underlying physical device directory. Merge both views, preferring the class
     * path when a driver exports the same attribute in both places.
     */
    private async fileIndex(directory: string): Promise<HwmonFileIndex> {
      const physical = `${directory}/device`;
      const [classNames, deviceNames] = await Promise.all([
        this.reader.listFileNames(directory), this.reader.listFileNames(physical)
      ]);
      const paths = new Map<string, string>();
      for (const name of deviceNames) paths.set(name, `${physical}/${name}`);
      for (const name of classNames) paths.set(name, `${directory}/${name}`);
      return { paths, names: Array.from(paths.keys()).sort() };
    }

    private defaultLabel(parsed: HwmonMeasurementName): string {
      // Keep ABI-like labels so I18n can localize them without baking a locale into the provider.
      return `${parsed.prefix}${parsed.index}`;
    }

    private async discover(): Promise<void> {
      const root = "/sys/class/hwmon";
      const names = (await this.reader.listFileNames(root)).filter(name => /^hwmon\d+$/.test(name));
      const groups = await mapLimit(names, 2, async name => {
        const directory = `${root}/${name}`;
        const [rawChip, files, classLink, deviceLink] = await Promise.all([
          this.reader.readText(`${directory}/name`), this.fileIndex(directory),
          this.reader.readLink(directory), this.reader.readLink(`${directory}/device`)
        ]);
        const chip = safeText(rawChip ?? name, name);
        const devicePath = stableHwmonDevicePath(deviceLink ?? classLink ?? directory);
        const groupId = hwmonSensorId(chip, devicePath, "group");
        const candidates = new Map<string, HwmonMeasurementName[]>();
        for (const file of files.names) {
          const parsed = sensorMeasurementFromName(file);
          if (!parsed) continue;
          const stem = `${parsed.prefix}${parsed.index}`;
          const current = candidates.get(stem) ?? [];
          current.push(parsed); candidates.set(stem, current);
        }
        const runtimeStatus = `${directory}/device/power/runtime_status`;
        const runtimeStatusPath = /^(?:amdgpu|radeon|nouveau|nvidia|i915|xe)$/.test(chip)
          && (await this.reader.readText(runtimeStatus)) !== null ? runtimeStatus : undefined;
        const definitions: SensorDefinition[] = [];
        for (const [stem, measurements] of candidates) {
          if (this.disposed) continue;
          // Prefer the instantaneous/direct ABI input. If a driver exposes only a
          // hardware-averaged voltage/current/power channel, use that rather than
          // dropping the sensor entirely.
          const selected = measurements.find(item => item.item === "input") ?? measurements.find(item => item.item === "average");
          if (!selected) continue;
          const sourceName = `${stem}_${selected.item}`;
          const sourcePath = files.paths.get(sourceName);
          if (!sourcePath) continue;
          const locate = (suffix: string): string | undefined => files.paths.get(`${stem}_${suffix}`);
          const labelPath = locate("label"), maxPath = locate("max"), criticalPath = locate("crit");
          const [labelText, maxText, criticalText] = await Promise.all([
            labelPath ? this.reader.readText(labelPath) : Promise.resolve(null),
            maxPath ? this.reader.readText(maxPath) : Promise.resolve(null),
            criticalPath ? this.reader.readText(criticalPath) : Promise.resolve(null)
          ]);
          const critical = hwmonLimit(selected.kind, criticalText);
          if (chip === "fam15h_power") {
            const current = parseHwmonValue(selected.kind, (await this.reader.readText(sourcePath)) ?? "");
            if (brokenPackagePower(chip, selected.kind, current, critical)) continue;
          }
          const label = safeText(labelText ?? "", this.defaultLabel(selected));
          definitions.push({
            id: hwmonSensorId(chip, devicePath, stem), providerId: "hwmon", groupId, group: chip, devicePath,
            label, kind: selected.kind, unit: sensorUnitForKind(selected.kind), sourcePath, runtimeStatusPath,
            faultPath: locate("fault") ?? locate("input_fault"),
            // amdgpu's fanN_enable is the control mode: 0 means automatic, not "sensor off".
            enablePath: chip === "amdgpu" && selected.kind === "fan" ? undefined : locate("enable"),
            alarmPaths: ["alarm", "min_alarm", "max_alarm", "lcrit_alarm", "crit_alarm", "emergency_alarm", "cap_alarm"]
              .map(locate).filter((path): path is string => path !== undefined),
            sourceQuality: "direct", sourceItem: selected.item,
            max: hwmonLimit(selected.kind, maxText),
            critical
          });
        }
        return definitions;
      });
      if (this.disposed) return;
      const definitions = ([] as SensorDefinition[]).concat(...groups).sort((a, b) => a.groupId.localeCompare(b.groupId)
        || a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label, undefined, { numeric: true }));
      this.registry.replaceProviderSensors("hwmon", definitions);
    }
  }
}
