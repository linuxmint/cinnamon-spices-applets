// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export interface NumericTelemetryCandidate {
    readonly path: string;
    readonly scale?: number;
    readonly min?: number;
    readonly max?: number;
    readonly quality?: TelemetryQuality;
    readonly source?: string;
    readonly allowZero?: boolean;
  }

  export interface ResolvedTelemetryNumber {
    readonly value: number;
    readonly provenance: TelemetryProvenance;
  }
  /** `time` is when the value was read, for running totals turned into rates. */
  export interface TimedTelemetryNumber extends ResolvedTelemetryNumber { readonly time: number; }

  export function finiteTelemetryNumber(text: string | null): number | null {
    if (text === null) return null;
    const trimmed = text.trim();
    if (!trimmed || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return null;
    const value = Number(trimmed);
    return Number.isFinite(value) ? value : null;
  }

  export async function readFirstTelemetryNumber(reader: SystemReader, candidates: readonly NumericTelemetryCandidate[]): Promise<ResolvedTelemetryNumber | null> {
    for (const candidate of candidates) {
      const raw = finiteTelemetryNumber(await reader.readText(candidate.path));
      if (raw === null) continue;
      const value = raw * (candidate.scale ?? 1);
      if (!Number.isFinite(value)) continue;
      if (candidate.allowZero === false && value === 0) continue;
      if (candidate.min !== undefined && value < candidate.min) continue;
      if (candidate.max !== undefined && value > candidate.max) continue;
      return { value, provenance: { source: candidate.source ?? candidate.path, quality: candidate.quality ?? "direct" } };
    }
    return null;
  }

  export async function readTelemetryNumbers(reader: SystemReader, candidates: readonly NumericTelemetryCandidate[]): Promise<readonly TimedTelemetryNumber[]> {
    const values = await mapLimit(candidates, 6, async candidate => {
      const { text, time } = await readCounter(reader, candidate.path);
      const raw = finiteTelemetryNumber(text);
      if (raw === null) return null;
      const value = raw * (candidate.scale ?? 1);
      if (!Number.isFinite(value)) return null;
      if (candidate.allowZero === false && value === 0) return null;
      if (candidate.min !== undefined && value < candidate.min) return null;
      if (candidate.max !== undefined && value > candidate.max) return null;
      return { value, provenance: { source: candidate.source ?? candidate.path, quality: candidate.quality ?? "direct" }, time } as TimedTelemetryNumber;
    });
    return values.filter((value): value is TimedTelemetryNumber => value !== null);
  }

  export function normalizePciAddress(value: string | null): string | null {
    if (!value) return null;
    const match = /(?:(?:0x)?([0-9a-fA-F]{4,8}):)?([0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.[0-7])/.exec(value);
    if (!match) return null;
    // Linux sysfs normally uses a 16-bit PCI domain while vendor tools such as
    // nvidia-smi may print eight hex digits. Keep the domain in the canonical
    // identity to avoid collisions on multi-domain hosts. Short BDF input is
    // treated as domain 0000 only for legacy compatibility.
    const rawDomain = (match[1] ?? "0000").toLowerCase();
    const domain = rawDomain.slice(-4).padStart(4, "0");
    return `${domain}:${match[2].toLowerCase()}`;
  }

  export function shortPciAddress(value: string | null): string | null {
    const normalized = normalizePciAddress(value);
    return normalized ? normalized.slice(5) : null;
  }

  export function pathBasename(path: string | null): string | null {
    if (!path) return null;
    const clean = path.replace(/\/+$/, "");
    const at = clean.lastIndexOf("/");
    return clean.slice(at + 1) || null;
  }

  export function parseKeyValueLines(text: string | null): ReadonlyMap<string, string> {
    const values = new Map<string, string>();
    if (!text) return values;
    for (const raw of text.split(/\n/)) {
      const split = raw.indexOf("=");
      if (split <= 0) continue;
      const key = raw.slice(0, split).trim();
      const value = raw.slice(split + 1).trim();
      if (key && value) values.set(key, value);
    }
    return values;
  }

  export function stableHardwareId(kind: string, vendor: string | null, address: string | null, driver: string | null, fallback: string): string {
    const cleanKind = safeText(kind, "device").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
    const cleanVendor = safeText(vendor ?? "", "unknown").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
    const cleanAddress = normalizePciAddress(address) ?? safeText(address ?? "", "").toLowerCase().replace(/[^a-z0-9._:-]+/g, "-");
    if (cleanAddress) return `${cleanKind}:${cleanVendor}:${cleanAddress}`;
    const cleanDriver = safeText(driver ?? "", "unknown").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
    const cleanFallback = safeText(fallback, "device").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
    return `${cleanKind}:${cleanVendor}:${cleanDriver}:${cleanFallback}`;
  }

  export function uniqueStrings(values: readonly (string | null | undefined)[]): string[] {
    const result: string[] = [];
    for (const value of values) if (value && !result.includes(value)) result.push(value);
    return result;
  }
}
