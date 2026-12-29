namespace CinnaMetrics {
  const Gettext = imports.gettext;
  const GLibI18n = imports.gi.GLib;

  const EN = {
    processor: "PROCESSOR", logical: "Logical CPUs", memory: "MEMORY", available: "Available",
    estimated: "Available (estimate)", usage: "Usage", swap: "Swap", noSwap: "Not configured",
    network: "NETWORK", interface: "Interface", download: "Download", upload: "Upload",
    received: "Received (interface)", sent: "Sent (interface)", details: "Interfaces and totals", state: "State",
    physical: "Physical", virtual: "Virtual", storage: "STORAGE", disk: "Disk", filesystem: "Filesystem",
    total: "Total", used: "Used", free: "Free", read: "Read", write: "Write", activity: "Activity", iops: "IOPS",
    storageDetails: "Capacity and I/O", gpu: "GPU", battery: "BATTERY", power: "Power", voltage: "Voltage",
    current: "Current", energy: "Energy", frequency: "Frequency", health: "Health", cycles: "Cycles",
    remaining: "Time remaining", linkSpeed: "Link speed", signal: "Wi-Fi signal", hardware: "HARDWARE SENSORS",
    noSensors: "No hwmon sensors available", rescan: "Rescan sensors", unavailable: "N/A", fault: "Fault",
    disabled: "Disabled", invalid: "Invalid", suspended: "Sleeping", awake: "Active", idle: "Idle", alertAttention: "attention", alertWarning: "warning", alertCritical: "critical", alarm: "alarm", auto: "Automatic",
    sum: "Sum all (may double-count traffic)", missing: "Missing (saved selection)", cpuIntel: "Intel CPU",
    cpuAmd: "AMD CPU", memorySensor: "Memory / SPD", wifi: "Intel Wi-Fi", acpi: "ACPI thermal zone",
    loading: "Collecting data", version: "Version", pending: "New sensors appear when reopening the menu",
    paused: "Waiting for reading"
  } as const;

  export type TextKey = keyof typeof EN;

  let domain = "cinnametrics@mykesarria";

  /** Cinnamon installs each Spice's catalog in the user locale directory. */
  export function configureTranslations(uuid: string): void {
    domain = uuid || "cinnametrics@mykesarria";
    Gettext.bindtextdomain(domain, `${GLibI18n.get_user_data_dir()}/locale`);
  }

  function gettext(message: string): string {
    try { return Gettext.dgettext(domain, message) || message; }
    catch (_) { return message; }
  }
  function ngettext(singular: string, plural: string, count: number): string {
    try { return Gettext.dngettext(domain, singular, plural, count) || (count === 1 ? singular : plural); }
    catch (_) { return count === 1 ? singular : plural; }
  }
  function substitute(message: string, values: readonly (string | number)[]): string {
    let index = 0;
    return message.replace(/%(?:%|s|d)/g, token => {
      if (token === "%%") return "%";
      const value = values[index++];
      if (token === "%d") return String(Math.trunc(Number(value)));
      return String(value ?? "");
    });
  }

  export class I18n {
    /** Translate a complete English source string through the Cinnamon gettext domain. */
    tr(message: string): string { return gettext(message); }
    /** Translate and substitute printf-style %s/%d placeholders. */
    format(message: string, ...values: readonly (string | number)[]): string { return substitute(gettext(message), values); }
    /** Translate a singular/plural pair and replace %d with the count. */
    plural(singular: string, plural: string, count: number): string {
      return substitute(ngettext(singular, plural, count), [count]);
    }
    text(key: TextKey): string { return gettext(EN[key]); }

    sensorLabel(label: string): string {
      const raw = label.trim();
      const temp = /^temp(\d+)$/i.exec(raw);
      if (temp) return temp[1] === "1" ? this.tr("Temperature") : this.format("Temperature %s", temp[1]);
      const fan = /^fan(\d+)$/i.exec(raw);
      if (fan) return this.format("Fan %s", fan[1]);
      const generic = /^(in|curr|power|energy|freq|humidity)(\d+)$/i.exec(raw);
      if (generic) {
        const names: Record<string, string> = { in: "Voltage", curr: "Current", power: "Power", energy: "Energy",
          freq: "Frequency", humidity: "Humidity" };
        return this.format("%s %s", this.tr(names[generic[1].toLowerCase()]), generic[2]);
      }
      return label;
    }
    group(chip: string): string {
      if (/^coretemp/.test(chip)) return `${this.text("cpuIntel")} · ${chip}`;
      if (/^(k10temp|k8temp|zenpower)/.test(chip)) return `${this.text("cpuAmd")} · ${chip}`;
      if (/^nvme/.test(chip)) return `SSD NVMe · ${chip}`;
      if (/^spd5118/.test(chip)) return `${this.text("memorySensor")} · ${chip}`;
      if (/^iwlwifi/.test(chip)) return `${this.text("wifi")} · ${chip}`;
      if (/^acpitz/.test(chip)) return `${this.text("acpi")} · ${chip}`;
      if (/^amdgpu/.test(chip)) return `AMD GPU · ${chip}`;
      if (/^(nouveau|nvidia)/.test(chip)) return `NVIDIA GPU · ${chip}`;
      return chip;
    }
    batteryStatus(status: string): string {
      const normalized = status.trim().toLowerCase();
      const labels: Record<string, string> = {
        charging: "Charging", discharging: "Discharging", full: "Full", "not charging": "Not charging", unknown: "Unknown"
      };
      return labels[normalized] ? this.tr(labels[normalized]) : status;
    }
    networkState(state: string): string {
      const normalized = state.trim().toLowerCase();
      const labels: Record<string, string> = {
        up: "Up", down: "Down", unknown: "Unknown", dormant: "Dormant", lowerlayerdown: "Lower layer down", testing: "Testing"
      };
      return labels[normalized] ? this.tr(labels[normalized]) : state;
    }
    status(status: ReadingStatus): string { return status === "ok" ? "" : this.text(status); }
  }
}
