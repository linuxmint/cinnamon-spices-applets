// SPDX-License-Identifier: GPL-3.0-or-later
namespace CinnaMetrics {
  /**
   * Same convention as df(1): used = blocks in use, percent = used / (used + available).
   * Root-reserved free blocks are neither "used" nor available, so total - available
   * would overstate usage (by ~5 points on a default ext4).
   */
  export function filesystemUsage(info: FilesystemInfo | null | undefined): { used: number | null; percent: number | null } {
    if (!info) return { used: null, percent: null };
    const total = info.totalBytes, free = info.freeBytes;
    const used = info.usedBytes !== undefined ? Math.max(0, Math.min(total, info.usedBytes)) : Math.max(0, Math.min(total, total - free));
    const denominator = used + free;
    return { used, percent: denominator > 0 ? Math.min(100, used / denominator * 100) : null };
  }

  interface BlockTopology {
    readonly parentName: string | null; readonly displayName: string | null; readonly stableId: string;
    readonly incarnation: string; readonly checkedAt: number;
  }
  interface BlockIncarnation { readonly token: string; readonly link: string | null; }
  interface MountDeviceResolution { readonly sysfsPath: string | null; readonly name: string | null; readonly checkedAt: number; }
  interface CachedFilesystem { readonly info: FilesystemInfo | null; readonly checkedAt: number; }

  function byIdPriority(alias: string): number {
    if (/^(?:wwn-|nvme-eui\.|nvme-uuid\.|dm-uuid-)/.test(alias)) return 0;
    if (/^(?:ata-|scsi-)/.test(alias)) return 1;
    if (/^(?:usb-|mmc-)/.test(alias)) return 2;
    if (/^dm-name-/.test(alias)) return 3;
    return 10;
  }
  function stableSysfsBlockId(link: string | null, name: string, parentName: string | null, partition: string | null, nsid: string | null): string {
    if (!link) return `kernel:${name}`; // last-resort identity when the kernel exposes no topology/alias
    let base = link.replace(/\/+$/, "");
    const blockAt = base.indexOf("/block/");
    if (blockAt >= 0) base = base.slice(0, blockAt);
    else if (/^nvme\d+n\d+(?:p\d+)?$/.test(name)) {
      base = base.replace(/\/nvme\/nvme\d+\/nvme\d+n\d+(?:\/nvme\d+n\d+p\d+)?$/, "/nvme");
    } else {
      const tail = `/${name}`;
      if (base.endsWith(tail)) base = base.slice(0, -tail.length);
      if (parentName && base.endsWith(`/${parentName}`)) base = base.slice(0, -(parentName.length + 1));
    }
    base = base.replace(/^\/sys\/devices\//, "");
    const namespace = nsid ? `:ns${safeText(nsid, "").replace(/[^A-Za-z0-9._-]+/g, "-")}` : "";
    const part = partition ? `:part${partition}` : "";
    return `sysfs:${base || link}${namespace}${part}`;
  }

  export class StorageProvider {
    private previous = new Map<string, DiskStat>();
    private previousTime: number | null = null;
    private readonly topology = new Map<string, BlockTopology>();
    private readonly incarnations = new Map<string, string>();
    private readonly mountDevices = new Map<string, MountDeviceResolution>();
    private readonly mountFilesystems = new Map<string, CachedFilesystem>();
    private blockAliases = new Map<string, string>();
    private blockAliasesAt = -Infinity;
    constructor(private readonly reader: SystemReader) {}

    requestRescan(): void {
      this.topology.clear(); this.incarnations.clear(); this.mountDevices.clear(); this.mountFilesystems.clear();
      this.blockAliases.clear(); this.blockAliasesAt = -Infinity;
      // A manual/hotplug rescan establishes fresh diskstats baselines rather than
      // comparing a potentially different device incarnation with old counters.
      this.previous.clear(); this.previousTime = null;
    }

    private async discoverBlockAliases(now: number, force = false): Promise<ReadonlyMap<string, string>> {
      if (!force && now - this.blockAliasesAt < 60) return this.blockAliases;
      const root = "/dev/disk/by-id";
      const names = await this.reader.listFileNames(root);
      const pairs = await mapLimit(names, 6, async alias => {
        const target = await this.reader.readLink(`${root}/${alias}`);
        return { alias, device: pathBasename(target) };
      });
      const next = new Map<string, string>();
      for (const pair of pairs) {
        if (!pair.device) continue;
        const old = next.get(pair.device);
        if (!old || byIdPriority(pair.alias) < byIdPriority(old) || (byIdPriority(pair.alias) === byIdPriority(old) && pair.alias < old))
          next.set(pair.device, pair.alias);
      }
      this.blockAliases = next; this.blockAliasesAt = now;
      return this.blockAliases;
    }

    private async blockIncarnation(name: string): Promise<BlockIncarnation> {
      const link = await this.reader.readLink(`/sys/class/block/${name}`);
      const parent = parentBlockDeviceName(name);
      // diskseq is a kernel-provided incarnation counter specifically useful for
      // detecting removal/re-addition when the same sda/sdb and major:minor are
      // reused. Partitions commonly inherit the whole-disk sequence, so fall back
      // to the parent when the partition itself does not expose it.
      const direct = safeText((await this.reader.readText(`/sys/class/block/${name}/diskseq`)) ?? "", "");
      const inherited = !direct && parent
        ? safeText((await this.reader.readText(`/sys/class/block/${parent}/diskseq`)) ?? "", "") : "";
      const diskseq = direct || inherited;
      const token = diskseq ? `diskseq:${diskseq}|${link ?? name}` : `sysfs:${link ?? name}`;
      return { token, link };
    }

    private async blockTopology(name: string, now: number, stableAlias: string | null, incarnation: BlockIncarnation): Promise<BlockTopology> {
      const cached = this.topology.get(name);
      if (cached && cached.incarnation === incarnation.token && now - cached.checkedAt < 60
        && (!stableAlias || cached.stableId === `by-id:${stableAlias}`)) return cached;
      const link = incarnation.link;
      const namedParent = parentBlockDeviceName(name);
      const sysfsParent = parentBlockDeviceFromSysfsPath(link, name);
      const parentName = namedParent ?? (link?.includes("/block/") ? sysfsParent : null);
      let displayName: string | null = null, dmUuid: string | null = null;
      if (/^dm-\d+$/.test(name)) {
        const [nameText, uuidText] = await Promise.all([
          this.reader.readText(`/sys/class/block/${name}/dm/name`), this.reader.readText(`/sys/class/block/${name}/dm/uuid`)
        ]);
        displayName = safeText(nameText ?? "", "") || null;
        dmUuid = safeText(uuidText ?? "", "") || null;
      }
      const [partitionText, nsidText] = await Promise.all([
        this.reader.readText(`/sys/class/block/${name}/partition`),
        this.reader.readText(`/sys/class/block/${parentName ?? name}/nsid`)
      ]);
      const partition = safeText(partitionText ?? "", "") || null;
      const nsid = safeText(nsidText ?? "", "") || null;
      const stableId = stableAlias ? `by-id:${stableAlias}` : dmUuid ? `dm-uuid:${dmUuid}`
        : stableSysfsBlockId(link, name, parentName, partition, nsid);
      const value = { parentName, displayName, stableId, incarnation: incarnation.token, checkedAt: now };
      this.topology.set(name, value); return value;
    }

    private async resolveMountDevice(major: number, minor: number, now: number, force = false): Promise<MountDeviceResolution> {
      const key = `${major}:${minor}`;
      const cached = this.mountDevices.get(key);
      if (!force && cached && now - cached.checkedAt < 30) return cached;
      const sysfsPath = await this.reader.readLink(`/sys/dev/block/${key}`);
      const value = { sysfsPath, name: blockDeviceNameFromSysfsPath(sysfsPath), checkedAt: now };
      this.mountDevices.set(key, value); return value;
    }

    private async filesystemInfo(path: string, now: number, root: FilesystemInfo | null): Promise<FilesystemInfo | null> {
      if (path === "/") return root;
      const cached = this.mountFilesystems.get(path);
      if (cached && now - cached.checkedAt < 30) return cached.info;
      const info = await this.reader.queryFilesystem(path);
      this.mountFilesystems.set(path, { info, checkedAt: now });
      return info;
    }

    async sample(): Promise<StorageMetrics | null> {
      const now = this.reader.monotonicSeconds();
      const [{ text: diskText, time: countedAt }, mountText, filesystem] = await Promise.all([
        readCounter(this.reader, "/proc/diskstats"), this.reader.readText("/proc/self/mountinfo"), this.reader.queryFilesystem("/")
      ]);
      const stats = parseDiskStats(diskText);
      // A size of 0 sectors is a device without media: an ejected pendrive, an
      // empty card-reader slot. Its sdX node stays in diskstats but it has no
      // capacity or I/O to show. Unreadable size keeps the device (no guess).
      const candidates = Array.from(stats.values()).filter(stat => displayableDiskDevice(stat.name));
      const sizes = await mapLimit(candidates, 6, stat => this.reader.readText(`/sys/class/block/${stat.name}/size`));
      const rawDevices = candidates.filter((_stat, index) => sizes[index]?.trim() !== "0");
      const incarnationPairs = await mapLimit(rawDevices, 6, async stat =>
        [stat.name, await this.blockIncarnation(stat.name)] as const);
      const currentIncarnations = new Map<string, BlockIncarnation>(incarnationPairs);
      let incarnationChanged = false;
      for (const [name, current] of currentIncarnations) {
        const previous = this.incarnations.get(name);
        if (previous !== current.token) {
          incarnationChanged = true;
          this.topology.delete(name);
        }
      }
      for (const name of this.incarnations.keys()) if (!currentIncarnations.has(name)) incarnationChanged = true;
      if (incarnationChanged) {
        // /dev/disk/by-id and /sys/dev/block can both be reused immediately after
        // hotplug; bypass their TTL whenever the active device set/incarnation changes.
        this.blockAliasesAt = -Infinity; this.mountDevices.clear();
      }
      const aliases = await this.discoverBlockAliases(now, incarnationChanged);
      // A later mount on the same path hides the earlier one, and statvfs only
      // ever answers for the one on top: keep the last entry of each path.
      const everyMount = parseMountInfo(mountText);
      const topmost = new Map(everyMount.map((item, index) => [item.mountPoint, index] as const));
      const allMounts = everyMount.filter((item, index) => topmost.get(item.mountPoint) === index);
      const mount = allMounts.find(item => item.mountPoint === "/") ?? null;
      const rootMount: RootMount | null = mount ? { major: mount.major, minor: mount.minor, source: mount.source, fsType: mount.fsType } : null;
      const source = rootMount?.source ?? null;
      const shouldResolveSource = source !== null && /^(?:\/dev\/(?:mapper|disk)\/|\/dev\/root$)/.test(source);
      const [resolvedSource, rootSysfs] = await Promise.all([
        shouldResolveSource ? this.reader.readLink(source!) : Promise.resolve(null),
        rootMount ? this.resolveMountDevice(rootMount.major, rootMount.minor, now, true) : Promise.resolve(null)
      ]);
      const elapsed = this.previousTime === null ? 0 : countedAt - this.previousTime;

      const nextPrevious = new Map<string, DiskStat>();
      const devices = await mapLimit(rawDevices, 6, async stat => {
        const incarnation = currentIncarnations.get(stat.name)!;
        const baselineKey = `${stat.major}:${stat.minor}|${incarnation.token}`;
        const rate = calculateDiskRate(this.previous.get(baselineKey) ?? null, stat, elapsed);
        nextPrevious.set(baselineKey, stat);
        const topology = await this.blockTopology(stat.name, now, aliases.get(stat.name) ?? null, incarnation);
        return { major: stat.major, minor: stat.minor, name: stat.name, stableId: topology.stableId,
          readBytesPerSecond: rate.readBytesPerSecond, writeBytesPerSecond: rate.writeBytesPerSecond,
          readsPerSecond: rate.readsPerSecond, writesPerSecond: rate.writesPerSecond,
          utilizationPercent: rate.utilizationPercent, readLatencyMs: rate.readLatencyMs, writeLatencyMs: rate.writeLatencyMs,
          readBytesTotal: stat.sectorsRead * 512, writeBytesTotal: stat.sectorsWritten * 512,
          parentName: topology.parentName, displayName: topology.displayName,
          utilizationSource: rate.utilizationPercent === null ? null : { source: `/proc/diskstats:${stat.name}`, quality: "direct" } } as DiskDeviceMetrics;
      });

      // Some kernels expose throughput for a partition but only whole-disk busy time.
      // Borrow only utilization from the parent and mark it as derived; bytes/IOPS stay device-local.
      for (let i = 0; i < devices.length; i++) {
        const device = devices[i];
        if (device.utilizationPercent !== null) continue;
        const parent = device.parentName ?? parentBlockDeviceName(device.name);
        if (!parent) continue;
        const parentDevice = devices.find(candidate => candidate.name === parent);
        if (parentDevice?.utilizationPercent !== null && parentDevice?.utilizationPercent !== undefined)
          devices[i] = { ...device, utilizationPercent: parentDevice.utilizationPercent,
            utilizationSource: { source: `/proc/diskstats:${parent}`, quality: "derived" } };
      }
      devices.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

      const rootStat = resolveRootDiskStat(stats, rootMount, resolvedSource, rootSysfs?.sysfsPath ?? null);
      const rootDevice = rootStat ? devices.find(device => device.major === rootStat.major && device.minor === rootStat.minor) ?? null : null;
      let activityDevice = rootDevice;
      if (rootDevice && rootDevice.utilizationPercent === null) {
        const parent = rootDevice.parentName ?? parentBlockDeviceName(rootDevice.name);
        if (parent) activityDevice = devices.find(device => device.name === parent) ?? rootDevice;
      }
      const total = filesystem?.totalBytes ?? null, free = filesystem?.freeBytes ?? null;
      const { used, percent } = filesystemUsage(filesystem);
      const root: RootStorageMetrics | null = (filesystem || rootMount || rootDevice) ? {
        path: "/", source: rootMount?.source ?? null, fsType: rootMount?.fsType ?? null, readOnly: mount?.readOnly === true,
        deviceName: rootDevice?.name ?? rootSysfs?.name ?? blockDeviceNameFromPath(resolvedSource) ?? blockDeviceNameFromPath(rootMount?.source ?? null),
        totalBytes: total, freeBytes: free, usedBytes: used, usedPercent: percent,
        readBytesPerSecond: rootDevice?.readBytesPerSecond ?? null, writeBytesPerSecond: rootDevice?.writeBytesPerSecond ?? null,
        readsPerSecond: rootDevice?.readsPerSecond ?? null, writesPerSecond: rootDevice?.writesPerSecond ?? null,
        utilizationPercent: activityDevice?.utilizationPercent ?? null,
        utilizationSource: activityDevice?.utilizationSource ?? null,
        readLatencyMs: rootDevice?.readLatencyMs ?? null, writeLatencyMs: rootDevice?.writeLatencyMs ?? null,
        parentName: rootDevice?.parentName ?? null, displayName: rootDevice?.displayName ?? null
      } : null;

      const visibleMounts = allMounts.filter(displayableMount)
        .sort((a, b) => a.mountPoint === "/" ? -1 : b.mountPoint === "/" ? 1 : a.mountPoint.localeCompare(b.mountPoint))
        .slice(0, 64);
      const mounts = await mapLimit(visibleMounts, 4, async info => {
        const [fs, resolved] = await Promise.all([
          this.filesystemInfo(info.mountPoint, now, filesystem), this.resolveMountDevice(info.major, info.minor, now)
        ]);
        const mountTotal = fs?.totalBytes ?? null, mountFree = fs?.freeBytes ?? null;
        const { used: mountUsed, percent: mountPercent } = filesystemUsage(fs);
        return { path: info.mountPoint, source: info.source, fsType: info.fsType, readOnly: info.readOnly === true,
          deviceName: resolved.name ?? blockDeviceNameFromPath(info.source),
          totalBytes: mountTotal, freeBytes: mountFree, usedBytes: mountUsed, usedPercent: mountPercent } as MountStorageMetrics;
      });
      const deduped = mounts.sort((a, b) => a.path.localeCompare(b.path));

      this.previous = nextPrevious; this.previousTime = countedAt;
      const activeNames = new Set(rawDevices.map(device => device.name));
      this.incarnations.clear();
      for (const [name, value] of currentIncarnations) this.incarnations.set(name, value.token);
      for (const name of Array.from(this.topology.keys())) if (!activeNames.has(name)) this.topology.delete(name);
      const activeMountKeys = new Set(visibleMounts.map(item => `${item.major}:${item.minor}`));
      if (rootMount) activeMountKeys.add(`${rootMount.major}:${rootMount.minor}`);
      for (const key of Array.from(this.mountDevices.keys())) if (!activeMountKeys.has(key)) this.mountDevices.delete(key);
      const activeMountPaths = new Set(visibleMounts.map(item => item.mountPoint));
      for (const path of Array.from(this.mountFilesystems.keys())) if (!activeMountPaths.has(path)) this.mountFilesystems.delete(path);

      if (!root && devices.length === 0 && deduped.length === 0) return null;
      return { root, devices, mounts: deduped };
    }
  }
}
