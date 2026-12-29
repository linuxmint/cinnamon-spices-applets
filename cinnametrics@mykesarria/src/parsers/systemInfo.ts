// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export interface LoadAverage { readonly one: number; readonly five: number; readonly fifteen: number; }

  export function parseLoadAverage(text: string | null): LoadAverage | null {
    if (!text) return null;
    const fields = text.trim().split(/\s+/);
    if (fields.length < 3) return null;
    const one = Number(fields[0]), five = Number(fields[1]), fifteen = Number(fields[2]);
    return [one, five, fifteen].every(value => Number.isFinite(value) && value >= 0) ? { one, five, fifteen } : null;
  }

  export function parseUptimeSeconds(text: string | null): number | null {
    if (!text) return null;
    const value = Number(text.trim().split(/\s+/)[0]);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  /** /proc/cpuinfo parser used as a low-overhead, architecture-tolerant frequency source. */
  export function parseCpuFrequencies(text: string | null): ReadonlyMap<string, number> {
    const result = new Map<string, number>();
    if (!text) return result;
    let processor: string | null = null;
    for (const raw of text.split(/\n/)) {
      const line = raw.trim();
      if (!line) { processor = null; continue; }
      const split = line.indexOf(":");
      if (split < 0) continue;
      const key = line.slice(0, split).trim().toLowerCase();
      const value = line.slice(split + 1).trim();
      if (key === "processor" && /^\d+$/.test(value)) { processor = `cpu${value}`; continue; }
      if (!processor) continue;
      if (key === "cpu mhz" || key === "clock") {
        const match = /([0-9]+(?:\.[0-9]+)?)\s*(?:mhz)?/i.exec(value);
        if (!match) continue;
        let mhz = Number(match[1]);
        if (!Number.isFinite(mhz) || mhz <= 0) continue;
        // Some architectures expose "clock : 1800MHz" while others may use GHz.
        if (/ghz/i.test(value)) mhz *= 1000;
        result.set(processor, mhz);
      }
    }
    return result;
  }

  export interface WirelessInfo { readonly signalDbm: number | null; readonly qualityPercent: number | null; }
  export function parseProcNetWireless(text: string | null): ReadonlyMap<string, WirelessInfo> {
    const result = new Map<string, WirelessInfo>();
    if (!text) return result;
    for (const raw of text.split(/\n/)) {
      const separator = raw.indexOf(":");
      if (separator < 0) continue;
      const name = raw.slice(0, separator).trim();
      const fields = raw.slice(separator + 1).trim().split(/\s+/);
      if (!name || fields.length < 3) continue;
      const qualityRaw = Number(fields[1].replace(/\.$/, ""));
      let level = Number(fields[2].replace(/\.$/, ""));
      if (Number.isFinite(level) && level > 0) level -= 256; // legacy unsigned wireless-tools representation
      const qualityPercent = Number.isFinite(qualityRaw) ? Math.max(0, Math.min(100, qualityRaw / 70 * 100)) : null;
      // 0 is WEXT's "no measurement" (level not updated): a real received signal
      // is always negative dBm, so never report "0 dBm".
      const signalDbm = Number.isFinite(level) && level >= -200 && level < 0 ? level : null;
      // cfg80211 derives quality from the signal: with no signal, a 0 quality is "no data", not 0%.
      result.set(name, { signalDbm, qualityPercent: signalDbm === null && qualityRaw === 0 ? null : qualityPercent });
    }
    return result;
  }
}
