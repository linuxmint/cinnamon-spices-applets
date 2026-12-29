// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  function batteryNumber(text: string | null): number | null { return finiteTelemetryNumber(text); }
  function micro(text: string | null): number | null { const value = batteryNumber(text); return value === null ? null : value / 1_000_000; }
  function nonNegativeMicro(text: string | null): number | null { const value = micro(text); return value !== null && value >= 0 ? value : null; }
  function safePercent(value: number | null): number | null {
    return value === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value));
  }
  function positiveSeconds(text: string | null): number | null {
    const value = batteryNumber(text);
    return value !== null && value > 0 && value < 10 * 365 * 24 * 3600 ? value : null;
  }
  interface BatteryMetadata { readonly manufacturer: string | null; readonly model: string | null; readonly serial: string | null; readonly checkedAt: number; }

  export class BatteryProvider {
    private readonly metadata = new Map<string, BatteryMetadata>();
    private readonly capabilities = new Map<string, Set<BatteryCapability>>();
    constructor(private readonly reader: SystemReader) {}
    requestRescan(): void { this.metadata.clear(); this.capabilities.clear(); }

    private async metadataFor(name: string, base: string, now: number): Promise<BatteryMetadata> {
      const cached = this.metadata.get(name);
      if (cached && now - cached.checkedAt < 300) return cached;
      // hidpp_battery_N (wireless mice and keyboards) gets a new N on every
      // reconnection; the serial number is what identifies the device.
      const numbered = /_\d+$/.test(name);
      const [manufacturerText, modelText, scopeText, serialText] = await Promise.all([
        this.reader.readText(`${base}/manufacturer`), this.reader.readText(`${base}/model_name`),
        numbered ? this.reader.readText(`${base}/scope`) : Promise.resolve(null),
        numbered ? this.reader.readText(`${base}/serial_number`) : Promise.resolve(null)
      ]);
      const serial = scopeText?.trim().toLowerCase() === "device" && serialText ? safeText(serialText) || null : null;
      const value = { manufacturer: manufacturerText ? safeText(manufacturerText) : null,
        model: modelText ? safeText(modelText) : null, serial, checkedAt: now };
      this.metadata.set(name, value); return value;
    }

    async sample(): Promise<BatteryMetrics | null> {
      const root = "/sys/class/power_supply";
      const now = this.reader.monotonicSeconds();
      const names = await this.reader.listFileNames(root);
      const batteries = await mapLimit(names, 3, async name => {
        const base = `${root}/${name}`;
        const [typeText, presentText] = await Promise.all([
          this.reader.readText(`${base}/type`), this.reader.readText(`${base}/present`)
        ]);
        const type = safeText(typeText ?? "");
        if (type.toLowerCase() !== "battery" || presentText?.trim() === "0") {
          this.metadata.delete(name); this.capabilities.delete(name);
          return null;
        }
        const keys = ["status", "capacity", "capacity_level", "energy_now", "energy_full", "energy_full_design", "power_now",
          "voltage_now", "voltage_avg", "voltage_min_design", "current_now", "current_avg", "charge_now", "charge_full", "charge_full_design",
          "cycle_count", "time_to_empty_now", "time_to_empty_avg", "time_to_full_now", "time_to_full_avg"] as const;
        const [values, meta] = await Promise.all([
          Promise.all(keys.map(key => this.reader.readText(`${base}/${key}`))), this.metadataFor(name, base, now)
        ]);
        const get = (key: typeof keys[number]): string | null => values[keys.indexOf(key)];
        const voltageVolts = nonNegativeMicro(get("voltage_now")) ?? nonNegativeMicro(get("voltage_avg"));
        const designVoltageVolts = nonNegativeMicro(get("voltage_min_design"));
        const nominalVoltageVolts = designVoltageVolts ?? voltageVolts;
        const directEnergyNowWh = nonNegativeMicro(get("energy_now")), directEnergyFullWh = nonNegativeMicro(get("energy_full"));
        let energyNowWh = directEnergyNowWh, energyFullWh = directEnergyFullWh, energyFullDesignWh = nonNegativeMicro(get("energy_full_design"));
        const chargeNowAh = nonNegativeMicro(get("charge_now")), chargeFullAh = nonNegativeMicro(get("charge_full")), chargeFullDesignAh = nonNegativeMicro(get("charge_full_design"));
        // Capacities are nominal quantities: use one voltage for all three, the
        // firmware's design value when present (as UPower does). With the terminal
        // voltage a charging pack held more than its total from about 88% up.
        if (energyNowWh === null && chargeNowAh !== null && nominalVoltageVolts !== null) energyNowWh = Math.abs(chargeNowAh * nominalVoltageVolts);
        if (energyFullWh === null && chargeFullAh !== null && nominalVoltageVolts !== null) energyFullWh = Math.abs(chargeFullAh * nominalVoltageVolts);
        if (energyFullDesignWh === null && chargeFullDesignAh !== null && nominalVoltageVolts !== null) energyFullDesignWh = Math.abs(chargeFullDesignAh * nominalVoltageVolts);
        const currentAmps = micro(get("current_now")) ?? micro(get("current_avg"));
        let powerWatts = micro(get("power_now"));
        if (powerWatts !== null) powerWatts = Math.abs(powerWatts);
        if (powerWatts === null && currentAmps !== null && (voltageVolts ?? designVoltageVolts) !== null)
          powerWatts = Math.abs(currentAmps * (voltageVolts ?? designVoltageVolts)!);
        const capacityRaw = batteryNumber(get("capacity"));
        const directCapacity = capacityRaw !== null && capacityRaw >= 0 && capacityRaw <= 100 ? capacityRaw : null;
        const capacityPercent = safePercent(directCapacity !== null ? directCapacity
          : directEnergyNowWh !== null && directEnergyFullWh !== null && directEnergyFullWh > 0 ? directEnergyNowWh / directEnergyFullWh * 100
            : chargeNowAh !== null && chargeFullAh !== null && chargeFullAh > 0 ? chargeNowAh / chargeFullAh * 100
              : energyNowWh !== null && energyFullWh !== null && energyFullWh > 0 ? energyNowWh / energyFullWh * 100 : null);
        const healthPercent = safePercent(energyFullWh !== null && energyFullDesignWh !== null && energyFullDesignWh > 0
          ? energyFullWh / energyFullDesignWh * 100 : chargeFullAh !== null && chargeFullDesignAh !== null && chargeFullDesignAh > 0
            ? Math.abs(chargeFullAh / chargeFullDesignAh * 100) : null);
        const status = safeText(get("status") ?? "Unknown", "Unknown");
        const discharging = /^discharging$/i.test(status), charging = /^charging$/i.test(status);
        const directEmpty = positiveSeconds(get("time_to_empty_now")) ?? positiveSeconds(get("time_to_empty_avg"));
        const directFull = positiveSeconds(get("time_to_full_now")) ?? positiveSeconds(get("time_to_full_avg"));
        // Charge over current needs no voltage at all, so it is the exact estimate.
        const amps = currentAmps !== null && currentAmps !== 0 ? Math.abs(currentAmps) : null;
        const chargeEmpty = chargeNowAh !== null && amps !== null ? chargeNowAh / amps * 3600 : null;
        const chargeFull = chargeNowAh !== null && chargeFullAh !== null && amps !== null ? Math.max(0, chargeFullAh - chargeNowAh) / amps * 3600 : null;
        const timeToEmptySeconds = discharging ? (directEmpty ?? chargeEmpty ?? (energyNowWh !== null && powerWatts !== null && powerWatts > 0
          ? energyNowWh / powerWatts * 3600 : null)) : null;
        const timeToFullSeconds = charging ? (directFull ?? chargeFull ?? (energyNowWh !== null && energyFullWh !== null && powerWatts !== null && powerWatts > 0
          ? Math.max(0, energyFullWh - energyNowWh) / powerWatts * 3600 : null)) : null;
        const cycleRaw = batteryNumber(get("cycle_count"));

        const caps = this.capabilities.get(name) ?? new Set<BatteryCapability>();
        caps.add("status");
        if (directCapacity !== null || energyNowWh !== null && energyFullWh !== null || chargeNowAh !== null && chargeFullAh !== null) caps.add("capacity");
        if (nonNegativeMicro(get("energy_now")) !== null || chargeNowAh !== null && nominalVoltageVolts !== null) caps.add("energy.now");
        if (nonNegativeMicro(get("energy_full")) !== null || chargeFullAh !== null && nominalVoltageVolts !== null) caps.add("energy.full");
        if (nonNegativeMicro(get("energy_full_design")) !== null || chargeFullDesignAh !== null && nominalVoltageVolts !== null) caps.add("energy.design");
        if (powerWatts !== null) caps.add("power");
        if (healthPercent !== null) caps.add("health");
        if (cycleRaw !== null && cycleRaw >= 0) caps.add("cycles");
        if (directEmpty !== null || directFull !== null || energyNowWh !== null && powerWatts !== null) caps.add("remaining");
        if (voltageVolts !== null) caps.add("voltage");
        if (currentAmps !== null) caps.add("current");
        this.capabilities.set(name, caps);

        return { id: meta.serial ? `${name.replace(/_\d+$/, "")}:${meta.serial}` : name, name, manufacturer: meta.manufacturer, model: meta.model, status, capacityPercent,
          energyNowWh, energyFullWh, energyFullDesignWh, powerWatts, voltageVolts, currentAmps,
          cycleCount: cycleRaw !== null && cycleRaw >= 0 ? Math.round(cycleRaw) : null, healthPercent,
          timeToEmptySeconds, timeToFullSeconds, capabilities: Array.from(caps).sort() } as BatteryDeviceMetrics;
      });
      const filtered = batteries.filter((battery): battery is BatteryDeviceMetrics => battery !== null);
      const active = new Set(filtered.map(battery => battery.name));
      for (const id of Array.from(this.metadata.keys())) if (!active.has(id)) this.metadata.delete(id);
      for (const id of Array.from(this.capabilities.keys())) if (!active.has(id)) this.capabilities.delete(id);
      return filtered.length ? { batteries: filtered } : null;
    }
  }
}
