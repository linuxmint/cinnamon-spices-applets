// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  export interface DiskStat {
    readonly major: number; readonly minor: number; readonly name: string;
    readonly readsCompleted: number; readonly sectorsRead: number; readonly writesCompleted: number; readonly sectorsWritten: number;
    readonly readTimeMs: number | null; readonly writeTimeMs: number | null; readonly ioTimeMs: number | null;
  }
  export interface RootMount { readonly major: number; readonly minor: number; readonly source: string; readonly fsType: string; }
  export interface MountInfo extends RootMount { readonly mountPoint: string; readonly readOnly?: boolean; }
  export interface DiskRate {
    readonly readBytesPerSecond: number | null; readonly writeBytesPerSecond: number | null;
    readonly readsPerSecond: number | null; readonly writesPerSecond: number | null;
    readonly utilizationPercent: number | null; readonly readLatencyMs: number | null; readonly writeLatencyMs: number | null;
  }

  const integer = (value: string): number | null => {
    if (!/^\d+$/.test(value)) return null;
    const parsed = Number(value); return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  };

  export function parseDiskStats(text: string | null): ReadonlyMap<string, DiskStat> {
    const result = new Map<string, DiskStat>();
    if (!text) return result;
    for (const raw of text.split(/\n/)) {
      const fields = raw.trim().split(/\s+/);
      if (fields.length < 10) continue;
      const major = integer(fields[0]), minor = integer(fields[1]);
      const readsCompleted = integer(fields[3]), sectorsRead = integer(fields[5]);
      const writesCompleted = integer(fields[7]), sectorsWritten = integer(fields[9]);
      const readTimeMs = fields.length > 6 ? integer(fields[6]) : null;
      const writeTimeMs = fields.length > 10 ? integer(fields[10]) : null;
      const ioTimeMs = fields.length > 12 ? integer(fields[12]) : null;
      const name = fields[2];
      if (major === null || minor === null || readsCompleted === null || sectorsRead === null
        || writesCompleted === null || sectorsWritten === null || !name) continue;
      result.set(`${major}:${minor}`, { major, minor, name, readsCompleted, sectorsRead, writesCompleted, sectorsWritten,
        readTimeMs, writeTimeMs, ioTimeMs });
    }
    return result;
  }

  function decodeMountField(value: string): string {
    return value.replace(/\\([0-7]{3})/g, (_match, octal: string) => String.fromCharCode(parseInt(octal, 8)));
  }

  export function parseMountInfo(text: string | null): readonly MountInfo[] {
    const result: MountInfo[] = [];
    if (!text) return result;
    for (const raw of text.split(/\n/)) {
      const line = raw.trim(); if (!line) continue;
      const split = line.indexOf(" - "); if (split < 0) continue;
      const pre = line.slice(0, split).split(/\s+/), post = line.slice(split + 3).split(/\s+/);
      if (pre.length < 6 || post.length < 2) continue;
      const dev = /^(\d+):(\d+)$/.exec(pre[2]); if (!dev) continue;
      const major = integer(dev[1]), minor = integer(dev[2]); if (major === null || minor === null) continue;
      // Field 6 holds the per-mount options ("ro,nosuid,..."); the super options after " - " may also say ro.
      const readOnly = pre[5].split(",").includes("ro") || (post[2] ?? "").split(",").includes("ro");
      result.push({ major, minor, mountPoint: decodeMountField(pre[4]), fsType: post[0], source: decodeMountField(post[1]), readOnly });
    }
    return result;
  }

  export function parseRootMountInfo(text: string | null): RootMount | null {
    const root = parseMountInfo(text).find(item => item.mountPoint === "/");
    return root ? { major: root.major, minor: root.minor, source: root.source, fsType: root.fsType } : null;
  }

  export function displayableMount(mount: MountInfo): boolean {
    if (!mount.mountPoint.startsWith("/")) return false;
    if (/^(?:proc|sysfs|devtmpfs|devpts|tmpfs|cgroup2?|securityfs|pstore|debugfs|tracefs|overlay|squashfs|autofs|mqueue|hugetlbfs|fusectl|configfs|efivarfs|ramfs|nsfs)$/i.test(mount.fsType)) return false;
    if (/^\/(?:proc|sys|dev|run)(?:\/|$)/.test(mount.mountPoint)) return false;
    return mount.source.startsWith("/dev/") || /^(?:btrfs|ext[234]|xfs|f2fs|bcachefs|zfs)$/i.test(mount.fsType);
  }

  export function blockDeviceNameFromPath(path: string | null): string | null {
    if (!path || !path.startsWith("/dev/")) return null;
    const clean = path.replace(/\/+$/, ""), slash = clean.lastIndexOf("/");
    const name = slash >= 0 ? clean.slice(slash + 1) : clean; return name || null;
  }

  /** Resolve a /sys/dev/block or /sys/class/block symlink target back to the kernel block name. */
  export function blockDeviceNameFromSysfsPath(path: string | null): string | null {
    if (!path) return null;
    const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
    if (!parts.length) return null;
    const name = parts[parts.length - 1];
    return name && /^[A-Za-z0-9._!+-]+$/.test(name) ? name : null;
  }

  export function parentBlockDeviceFromSysfsPath(path: string | null, child: string): string | null {
    if (!path) return null;
    const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
    const at = parts.lastIndexOf(child);
    if (at <= 0) return null;
    const parent = parts[at - 1];
    if (!parent || parent === "block" || parent === "virtual" || parent === "devices") return null;
    return parent;
  }

  export function parentBlockDeviceName(name: string): string | null {
    for (const pattern of [/^(nvme\d+n\d+)p\d+$/, /^(mmcblk\d+)p\d+$/, /^(pmem\d+)p\d+$/,
      /^((?:sd|hd|vd|xvd)[a-z]+)\d+$/, /^(dasd[a-z]+)\d+$/]) {
      const match = pattern.exec(name); if (match) return match[1];
    }
    return null;
  }
  export function resolveRootDiskStat(stats: ReadonlyMap<string, DiskStat>, mount: RootMount | null, resolvedSource: string | null = null, sysfsDevice: string | null = null): DiskStat | null {
    if (!mount) return null;
    const byMount = stats.get(`${mount.major}:${mount.minor}`); if (byMount) return byMount;
    const names: string[] = [];
    for (const path of [mount.source, resolvedSource]) { const name = blockDeviceNameFromPath(path); if (name && !names.includes(name)) names.push(name); }
    const sysfsName = blockDeviceNameFromSysfsPath(sysfsDevice); if (sysfsName && !names.includes(sysfsName)) names.push(sysfsName);
    const values = Array.from(stats.values());
    for (const name of names) { const exact = values.find(stat => stat.name === name); if (exact) return exact; }
    for (const name of names) {
      const parent = parentBlockDeviceFromSysfsPath(sysfsDevice, name) ?? parentBlockDeviceName(name);
      if (!parent) continue; const whole = values.find(stat => stat.name === parent); if (whole) return whole;
    }
    return null;
  }

  export function calculateDiskRate(previous: DiskStat | null, current: DiskStat, elapsedSeconds: number): DiskRate {
    const unavailable: DiskRate = { readBytesPerSecond: null, writeBytesPerSecond: null, readsPerSecond: null, writesPerSecond: null,
      utilizationPercent: null, readLatencyMs: null, writeLatencyMs: null };
    if (!previous || !Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0 || previous.major !== current.major || previous.minor !== current.minor) return unavailable;
    const dr = current.readsCompleted - previous.readsCompleted, dw = current.writesCompleted - previous.writesCompleted;
    const dsr = current.sectorsRead - previous.sectorsRead, dsw = current.sectorsWritten - previous.sectorsWritten;
    if ([dr, dw, dsr, dsw].some(value => value < 0 || !Number.isFinite(value))) return unavailable;
    let utilizationPercent: number | null = null;
    if (previous.ioTimeMs !== null && current.ioTimeMs !== null) {
      const dio = current.ioTimeMs - previous.ioTimeMs;
      if (Number.isFinite(dio) && dio >= 0) utilizationPercent = Math.min(100, Math.max(0, dio / (elapsedSeconds * 10)));
    }
    const readTimeDelta = previous.readTimeMs !== null && current.readTimeMs !== null ? current.readTimeMs - previous.readTimeMs : null;
    const writeTimeDelta = previous.writeTimeMs !== null && current.writeTimeMs !== null ? current.writeTimeMs - previous.writeTimeMs : null;
    const readLatencyMs = dr > 0 && readTimeDelta !== null && readTimeDelta >= 0 ? readTimeDelta / dr : null;
    const writeLatencyMs = dw > 0 && writeTimeDelta !== null && writeTimeDelta >= 0 ? writeTimeDelta / dw : null;
    return { readBytesPerSecond: dsr * 512 / elapsedSeconds, writeBytesPerSecond: dsw * 512 / elapsedSeconds,
      readsPerSecond: dr / elapsedSeconds, writesPerSecond: dw / elapsedSeconds, utilizationPercent, readLatencyMs, writeLatencyMs };
  }

  export function displayableDiskDevice(name: string): boolean { return !/^(?:loop|ram|zram|fd|sr)\d/i.test(name); }
}
