// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  interface PowercapSample { readonly energyMicroJoules: number; readonly maxMicroJoules: number | null; readonly time: number; }

  function nonNegativeNumber(text: string | null): number | null {
    const value = finiteTelemetryNumber(text);
    return value !== null && value >= 0 ? value : null;
  }
  function domainId(path: string, name: string): string {
    const base = path.split("/").filter(Boolean).pop() ?? "powercap";
    return `${base}:${safeText(name, base)}`;
  }
  function domainLooksLikePackage(name: string): boolean {
    return /(?:^|\b)(?:package|pkg)(?:[-_\s]*\d+)?(?:\b|$)/i.test(name);
  }
  function mayBePowercapDirectory(name: string): boolean {
    if (!name || /^(?:name|enabled|energy_uj|max_energy_range_uj|uevent)$/i.test(name)) return false;
    if (/^(?:constraint|power|subsystem|device)(?:_|$)/i.test(name)) return false;
    return true;
  }

  /** Linux powercap reader (Intel/AMD RAPL and other powercap domains). */
  export class PowercapProvider {
    private previous = new Map<string, PowercapSample>();
    private discovered: readonly string[] = [];
    private discoveredAt = -Infinity;
    constructor(private readonly reader: SystemReader) {}
    requestRescan(): void { this.previous.clear(); this.discovered = []; this.discoveredAt = -Infinity; }

    private async discover(now: number): Promise<readonly string[]> {
      if (now - this.discoveredAt < 60) return this.discovered;
      const root = "/sys/class/powercap";
      // sysfs exposes a zone both flat (/intel-rapl:0) and nested
      // (/intel-rapl/intel-rapl:0). Zone names are unique, so visit each once.
      const result = new Set<string>();
      let frontier: string[] = [root];
      const seen = new Set<string>();
      for (let depth = 0; depth < 4 && frontier.length; depth++) {
        const next: string[] = [];
        for (const parent of frontier) {
          const names = await this.reader.listFileNames(parent);
          for (const name of names) {
            if (!mayBePowercapDirectory(name)) continue;
            const path = `${parent}/${name}`;
            if (seen.has(name)) continue;
            seen.add(name);
            const energy = await this.reader.readText(`${path}/energy_uj`);
            if (energy !== null) result.add(path);
            // A domain may contain nested subdomains; list only plausible nodes.
            const children = await this.reader.listFileNames(path);
            if (children.length && depth < 3) next.push(path);
          }
        }
        frontier = next;
      }
      this.discovered = Array.from(result).sort(); this.discoveredAt = now;
      return this.discovered;
    }

    async sample(): Promise<PowercapMetrics | null> {
      const paths = await this.discover(this.reader.monotonicSeconds());
      if (!paths.length) { this.previous.clear(); return null; }
      const domains = await mapLimit(paths, 4, async path => {
        const [nameText, { text: energyText, time: now }, maxText, enabledText] = await Promise.all([
          this.reader.readText(`${path}/name`), readCounter(this.reader, `${path}/energy_uj`),
          this.reader.readText(`${path}/max_energy_range_uj`), this.reader.readText(`${path}/enabled`)]);
        const energy = nonNegativeNumber(energyText);
        if (energy === null) return null;
        if (enabledText !== null && enabledText.trim() === "0") return null;
        const name = safeText(nameText ?? path.split("/").pop() ?? "Power", "Power");
        const id = domainId(path, name), max = nonNegativeNumber(maxText);
        const old = this.previous.get(id);
        let powerWatts: number | null = null;
        if (old && now > old.time && now - old.time <= 30) {
          let delta = energy - old.energyMicroJoules;
          const range = max ?? old.maxMicroJoules;
          if (delta < 0 && range !== null && range > 0) {
            // Treat a decrease as wrap only when the old sample was near the
            // counter ceiling and the new one is near zero. Suspend/driver
            // reset can also decrease energy_uj and must establish a new baseline.
            const plausibleWrap = old.energyMicroJoules >= range * 0.75 && energy <= range * 0.25;
            delta = plausibleWrap ? delta + range : -1;
          }
          if (delta >= 0 && (!range || delta <= range)) {
            const watts = delta / 1_000_000 / (now - old.time);
            if (Number.isFinite(watts) && watts >= 0 && watts < 100_000) powerWatts = watts;
          }
        }
        this.previous.set(id, { energyMicroJoules: energy, maxMicroJoules: max, time: now });
        return { id, name, energyJoules: energy / 1_000_000,
          powerWatts: powerWatts !== null && Number.isFinite(powerWatts) && powerWatts >= 0 && powerWatts < 100_000 ? powerWatts : null } as PowerDomainMetrics;
      });
      const readable = domains.filter((domain): domain is PowerDomainMetrics => domain !== null);
      // intel-rapl-mmio is a second interface to the same package counter: adding
      // both would report twice the real power. Keep it only when it is the only one.
      const isMmio = (domain: PowerDomainMetrics): boolean => /^intel-rapl-mmio:/.test(domain.id);
      const filtered = readable.filter(domain => !isMmio(domain)
        || !readable.some(other => !isMmio(other) && other.name === domain.name));
      const active = new Set(readable.map(domain => domain.id));
      for (const id of Array.from(this.previous.keys())) if (!active.has(id)) this.previous.delete(id);
      if (!filtered.length) return null;
      const packageDomains = filtered.filter(domain => domainLooksLikePackage(domain.name));
      const packagePowers = packageDomains.map(domain => domain.powerWatts).filter((value): value is number => value !== null);
      return { domains: filtered, packagePowerWatts: packagePowers.length ? packagePowers.reduce((sum, value) => sum + value, 0) : null };
    }
  }
}
