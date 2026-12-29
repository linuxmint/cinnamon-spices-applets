"use strict";
var CinnaMetrics;
(function (CinnaMetrics) {
    /** Below 30 s, the longest gap over which rates are still computed. */
    CinnaMetrics.BACKGROUND_REFRESH_SECONDS = 25;
    /** Bound concurrent sensor work; no shell processes or unbounded Promise.all fan-out. */
    async function mapLimit(items, limit, fn) {
        const result = new Array(items.length);
        let index = 0;
        async function worker() {
            while (index < items.length) {
                const current = index++;
                result[current] = await fn(items[current]);
            }
        }
        await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, limit)) }, worker));
        return result;
    }
    CinnaMetrics.mapLimit = mapLimit;
    /** A wait short enough to know when, in between, the kernel answered. */
    const COUNTER_WAIT_SECONDS = 0.1;
    /**
     * Reads a running total together with the moment it was read, which every rate is
     * divided by. The kernel answers somewhere between asking and receiving; when
     * Cinnamon freezes in between, that moment is off by seconds, so read it again.
     */
    async function readCounter(reader, path) {
        for (let attempt = 1;; attempt++) {
            const asked = reader.monotonicSeconds();
            const text = await reader.readText(path);
            const received = reader.monotonicSeconds();
            if (text === null || received - asked <= COUNTER_WAIT_SECONDS || attempt === 3)
                return { text, time: (asked + received) / 2 };
        }
    }
    CinnaMetrics.readCounter = readCounter;
    function safeText(text, fallback = "") {
        return text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) || fallback;
    }
    CinnaMetrics.safeText = safeText;
    function integer(text) {
        if (text === null || !/^[+-]?\d+$/.test(text.trim()))
            return null;
        const value = Number(text.trim());
        return Number.isSafeInteger(value) ? value : null;
    }
    CinnaMetrics.integer = integer;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    function finiteTelemetryNumber(text) {
        if (text === null)
            return null;
        const trimmed = text.trim();
        if (!trimmed || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed))
            return null;
        const value = Number(trimmed);
        return Number.isFinite(value) ? value : null;
    }
    CinnaMetrics.finiteTelemetryNumber = finiteTelemetryNumber;
    async function readFirstTelemetryNumber(reader, candidates) {
        for (const candidate of candidates) {
            const raw = finiteTelemetryNumber(await reader.readText(candidate.path));
            if (raw === null)
                continue;
            const value = raw * (candidate.scale ?? 1);
            if (!Number.isFinite(value))
                continue;
            if (candidate.allowZero === false && value === 0)
                continue;
            if (candidate.min !== undefined && value < candidate.min)
                continue;
            if (candidate.max !== undefined && value > candidate.max)
                continue;
            return { value, provenance: { source: candidate.source ?? candidate.path, quality: candidate.quality ?? "direct" } };
        }
        return null;
    }
    CinnaMetrics.readFirstTelemetryNumber = readFirstTelemetryNumber;
    async function readTelemetryNumbers(reader, candidates) {
        const values = await CinnaMetrics.mapLimit(candidates, 6, async (candidate) => {
            const { text, time } = await CinnaMetrics.readCounter(reader, candidate.path);
            const raw = finiteTelemetryNumber(text);
            if (raw === null)
                return null;
            const value = raw * (candidate.scale ?? 1);
            if (!Number.isFinite(value))
                return null;
            if (candidate.allowZero === false && value === 0)
                return null;
            if (candidate.min !== undefined && value < candidate.min)
                return null;
            if (candidate.max !== undefined && value > candidate.max)
                return null;
            return { value, provenance: { source: candidate.source ?? candidate.path, quality: candidate.quality ?? "direct" }, time };
        });
        return values.filter((value) => value !== null);
    }
    CinnaMetrics.readTelemetryNumbers = readTelemetryNumbers;
    function normalizePciAddress(value) {
        if (!value)
            return null;
        const match = /(?:(?:0x)?([0-9a-fA-F]{4,8}):)?([0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.[0-7])/.exec(value);
        if (!match)
            return null;
        // Linux sysfs normally uses a 16-bit PCI domain while vendor tools such as
        // nvidia-smi may print eight hex digits. Keep the domain in the canonical
        // identity to avoid collisions on multi-domain hosts. Short BDF input is
        // treated as domain 0000 only for legacy compatibility.
        const rawDomain = (match[1] ?? "0000").toLowerCase();
        const domain = rawDomain.slice(-4).padStart(4, "0");
        return `${domain}:${match[2].toLowerCase()}`;
    }
    CinnaMetrics.normalizePciAddress = normalizePciAddress;
    function shortPciAddress(value) {
        const normalized = normalizePciAddress(value);
        return normalized ? normalized.slice(5) : null;
    }
    CinnaMetrics.shortPciAddress = shortPciAddress;
    function pathBasename(path) {
        if (!path)
            return null;
        const clean = path.replace(/\/+$/, "");
        const at = clean.lastIndexOf("/");
        return clean.slice(at + 1) || null;
    }
    CinnaMetrics.pathBasename = pathBasename;
    function parseKeyValueLines(text) {
        const values = new Map();
        if (!text)
            return values;
        for (const raw of text.split(/\n/)) {
            const split = raw.indexOf("=");
            if (split <= 0)
                continue;
            const key = raw.slice(0, split).trim();
            const value = raw.slice(split + 1).trim();
            if (key && value)
                values.set(key, value);
        }
        return values;
    }
    CinnaMetrics.parseKeyValueLines = parseKeyValueLines;
    function stableHardwareId(kind, vendor, address, driver, fallback) {
        const cleanKind = CinnaMetrics.safeText(kind, "device").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        const cleanVendor = CinnaMetrics.safeText(vendor ?? "", "unknown").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        const cleanAddress = normalizePciAddress(address) ?? CinnaMetrics.safeText(address ?? "", "").toLowerCase().replace(/[^a-z0-9._:-]+/g, "-");
        if (cleanAddress)
            return `${cleanKind}:${cleanVendor}:${cleanAddress}`;
        const cleanDriver = CinnaMetrics.safeText(driver ?? "", "unknown").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        const cleanFallback = CinnaMetrics.safeText(fallback, "device").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
        return `${cleanKind}:${cleanVendor}:${cleanDriver}:${cleanFallback}`;
    }
    CinnaMetrics.stableHardwareId = stableHardwareId;
    function uniqueStrings(values) {
        const result = [];
        for (const value of values)
            if (value && !result.includes(value))
                result.push(value);
        return result;
    }
    CinnaMetrics.uniqueStrings = uniqueStrings;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    function parseProcStatAll(text) {
        const cpus = new Map();
        for (const line of text.split("\n")) {
            const match = /^(cpu\d*)\s+(.+)$/.exec(line.trim());
            if (!match)
                continue;
            const tokens = match[2].trim().split(/\s+/);
            if (tokens.length < 4)
                continue;
            const parsed = tokens.map(CinnaMetrics.integer);
            if (parsed.some(value => value === null || value < 0))
                continue;
            // guest and guest_nice are already included in user/nice. Never add them twice.
            const fields = parsed.slice(0, 8);
            while (fields.length < 8)
                fields.push(0);
            cpus.set(match[1], { fields, idle: fields[3] + fields[4], total: fields.reduce((a, b) => a + b, 0) });
        }
        return cpus;
    }
    CinnaMetrics.parseProcStatAll = parseProcStatAll;
    function parseProcStat(text) { return parseProcStatAll(text).get("cpu") ?? null; }
    CinnaMetrics.parseProcStat = parseProcStat;
    function calculateCpuPercent(previous, current) {
        const deltas = current.fields.map((value, i) => value - previous.fields[i]);
        // Linux documents that iowait may decrease. Clamp that field alone; other
        // counter regressions indicate reset/hotplug and require a new baseline.
        if (deltas.some((value, i) => !Number.isFinite(value) || (i !== 4 && value < 0)))
            return null;
        deltas[4] = Math.max(0, deltas[4]);
        const total = deltas.reduce((a, b) => a + b, 0);
        if (total <= 0)
            return null;
        return Math.max(0, Math.min(100, 100 * (total - deltas[3] - deltas[4]) / total));
    }
    CinnaMetrics.calculateCpuPercent = calculateCpuPercent;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    function parseLoadAverage(text) {
        if (!text)
            return null;
        const fields = text.trim().split(/\s+/);
        if (fields.length < 3)
            return null;
        const one = Number(fields[0]), five = Number(fields[1]), fifteen = Number(fields[2]);
        return [one, five, fifteen].every(value => Number.isFinite(value) && value >= 0) ? { one, five, fifteen } : null;
    }
    CinnaMetrics.parseLoadAverage = parseLoadAverage;
    function parseUptimeSeconds(text) {
        if (!text)
            return null;
        const value = Number(text.trim().split(/\s+/)[0]);
        return Number.isFinite(value) && value >= 0 ? value : null;
    }
    CinnaMetrics.parseUptimeSeconds = parseUptimeSeconds;
    /** /proc/cpuinfo parser used as a low-overhead, architecture-tolerant frequency source. */
    function parseCpuFrequencies(text) {
        const result = new Map();
        if (!text)
            return result;
        let processor = null;
        for (const raw of text.split(/\n/)) {
            const line = raw.trim();
            if (!line) {
                processor = null;
                continue;
            }
            const split = line.indexOf(":");
            if (split < 0)
                continue;
            const key = line.slice(0, split).trim().toLowerCase();
            const value = line.slice(split + 1).trim();
            if (key === "processor" && /^\d+$/.test(value)) {
                processor = `cpu${value}`;
                continue;
            }
            if (!processor)
                continue;
            if (key === "cpu mhz" || key === "clock") {
                const match = /([0-9]+(?:\.[0-9]+)?)\s*(?:mhz)?/i.exec(value);
                if (!match)
                    continue;
                let mhz = Number(match[1]);
                if (!Number.isFinite(mhz) || mhz <= 0)
                    continue;
                // Some architectures expose "clock : 1800MHz" while others may use GHz.
                if (/ghz/i.test(value))
                    mhz *= 1000;
                result.set(processor, mhz);
            }
        }
        return result;
    }
    CinnaMetrics.parseCpuFrequencies = parseCpuFrequencies;
    function parseProcNetWireless(text) {
        const result = new Map();
        if (!text)
            return result;
        for (const raw of text.split(/\n/)) {
            const separator = raw.indexOf(":");
            if (separator < 0)
                continue;
            const name = raw.slice(0, separator).trim();
            const fields = raw.slice(separator + 1).trim().split(/\s+/);
            if (!name || fields.length < 3)
                continue;
            const qualityRaw = Number(fields[1].replace(/\.$/, ""));
            let level = Number(fields[2].replace(/\.$/, ""));
            if (Number.isFinite(level) && level > 0)
                level -= 256; // legacy unsigned wireless-tools representation
            const qualityPercent = Number.isFinite(qualityRaw) ? Math.max(0, Math.min(100, qualityRaw / 70 * 100)) : null;
            // 0 is WEXT's "no measurement" (level not updated): a real received signal
            // is always negative dBm, so never report "0 dBm".
            const signalDbm = Number.isFinite(level) && level >= -200 && level < 0 ? level : null;
            // cfg80211 derives quality from the signal: with no signal, a 0 quality is "no data", not 0%.
            result.set(name, { signalDbm, qualityPercent: signalDbm === null && qualityRaw === 0 ? null : qualityPercent });
        }
        return result;
    }
    CinnaMetrics.parseProcNetWireless = parseProcNetWireless;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    function parseMemInfo(text) {
        const values = new Map();
        for (const line of text.split("\n")) {
            const match = /^(\w+):\s+(\d+)\s+kB\s*$/.exec(line);
            if (!match)
                continue;
            const value = CinnaMetrics.integer(match[2]);
            if (value !== null && Number.isSafeInteger(value * 1024))
                values.set(match[1], value * 1024);
        }
        const totalBytes = values.get("MemTotal") ?? 0;
        if (totalBytes <= 0)
            return null;
        const estimatedAvailable = !values.has("MemAvailable");
        if (estimatedAvailable && !values.has("MemFree"))
            return null;
        // Fallback for older kernels, explicitly labelled as an estimate in the UI.
        const estimate = (values.get("MemFree") ?? 0) + (values.get("Buffers") ?? 0)
            + (values.get("Cached") ?? 0) + (values.get("SReclaimable") ?? 0) - (values.get("Shmem") ?? 0);
        const availableBytes = Math.max(0, Math.min(totalBytes, values.get("MemAvailable") ?? estimate));
        const usedBytes = totalBytes - availableBytes;
        const swapTotalBytes = values.get("SwapTotal") ?? 0;
        const swapFreeBytes = Math.min(swapTotalBytes, values.get("SwapFree") ?? swapTotalBytes);
        const swapUsedBytes = Math.max(0, swapTotalBytes - swapFreeBytes);
        return { totalBytes, availableBytes, usedBytes, percent: usedBytes / totalBytes * 100,
            estimatedAvailable, swapTotalBytes, swapUsedBytes,
            swapPercent: swapTotalBytes > 0 ? swapUsedBytes / swapTotalBytes * 100 : null };
    }
    CinnaMetrics.parseMemInfo = parseMemInfo;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    function parseNetDev(text) {
        const result = new Map();
        for (const line of text.split("\n")) {
            const separator = line.lastIndexOf(":");
            if (separator < 0)
                continue;
            const name = line.slice(0, separator).trim();
            if (!name || name === "lo")
                continue;
            const fields = line.slice(separator + 1).trim().split(/\s+/).map(CinnaMetrics.integer);
            if (fields.length < 16 || fields.some(value => value === null || value < 0))
                continue;
            result.set(name, { rxBytes: fields[0], txBytes: fields[8] });
        }
        return result;
    }
    CinnaMetrics.parseNetDev = parseNetDev;
    function calculateNetworkRate(previous, current, elapsed) {
        if (!Number.isFinite(elapsed) || elapsed <= 0 || current.rxBytes < previous.rxBytes || current.txBytes < previous.txBytes)
            return { rx: null, tx: null };
        return { rx: (current.rxBytes - previous.rxBytes) / elapsed, tx: (current.txBytes - previous.txBytes) / elapsed };
    }
    CinnaMetrics.calculateNetworkRate = calculateNetworkRate;
    function parseDefaultRoutes(ipv4, ipv6) {
        const routes = [];
        for (const line of (ipv4 ?? "").split("\n")) {
            const f = line.trim().split(/\s+/);
            if (f.length < 8 || f[1] !== "00000000" || f[7] !== "00000000")
                continue;
            const flags = parseInt(f[3], 16), metric = Number(f[6]);
            if (Number.isFinite(flags) && (flags & 1) && !(flags & 0x200) && Number.isFinite(metric) && metric >= 0)
                routes.push({ name: f[0], metric, family: 4 });
        }
        for (const line of (ipv6 ?? "").split("\n")) {
            const f = line.trim().split(/\s+/);
            if (f.length !== 10 || !/^0{32}$/.test(f[0]) || f[1] !== "00" || f[3] !== "00")
                continue;
            const flags = parseInt(f[8], 16), metric = parseInt(f[5], 16);
            if (Number.isFinite(flags) && (flags & 1) && !(flags & 0x200) && Number.isFinite(metric))
                routes.push({ name: f[9], metric, family: 6 });
        }
        return routes;
    }
    CinnaMetrics.parseDefaultRoutes = parseDefaultRoutes;
    /** A transparent heuristic, not a NetworkManager/policy-routing implementation. */
    function selectNetworkInterfaces(interfaces, routes, selection) {
        if (selection.startsWith("iface:")) {
            const name = selection.slice(6);
            return interfaces.some(item => item.name === name) ? [name] : [];
        }
        if (selection === "sum")
            return interfaces.map(item => item.name);
        const active = interfaces.filter(item => item.state === "up" || item.state === "unknown");
        const candidates = routes.filter(route => active.some(item => item.name === route.name)).slice();
        const physical = (name) => active.some(item => item.name === name && item.physical);
        // "Automatic" should follow the preferred default route first. Physical
        // interfaces are only a tie-breaker; otherwise a lower-metric VPN/tunnel
        // can be incorrectly ignored in favour of Ethernet/Wi-Fi.
        candidates.sort((a, b) => a.metric - b.metric || a.family - b.family
            || Number(physical(b.name)) - Number(physical(a.name)) || a.name.localeCompare(b.name));
        if (candidates.length)
            return [candidates[0].name];
        const fallback = active.find(item => item.physical)
            ?? active.find(item => !/^(veth|docker|br-|virbr|vnet|cni|flannel|podman)/.test(item.name));
        return fallback ? [fallback.name] : [];
    }
    CinnaMetrics.selectNetworkInterfaces = selectNetworkInterfaces;
    function aggregateNetwork(interfaces, selected) {
        const items = interfaces.filter(item => selected.indexOf(item.name) !== -1);
        const ready = items.length > 0 && items.every(item => item.rxBytesPerSecond !== null && item.txBytesPerSecond !== null);
        return { interfaces, selected,
            rxBytesTotal: items.length ? items.reduce((sum, item) => sum + item.rxBytes, 0) : null,
            txBytesTotal: items.length ? items.reduce((sum, item) => sum + item.txBytes, 0) : null,
            rxBytesPerSecond: ready ? items.reduce((sum, item) => sum + item.rxBytesPerSecond, 0) : null,
            txBytesPerSecond: ready ? items.reduce((sum, item) => sum + item.txBytesPerSecond, 0) : null };
    }
    CinnaMetrics.aggregateNetwork = aggregateNetwork;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    const integer = (value) => {
        if (!/^\d+$/.test(value))
            return null;
        const parsed = Number(value);
        return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
    };
    function parseDiskStats(text) {
        const result = new Map();
        if (!text)
            return result;
        for (const raw of text.split(/\n/)) {
            const fields = raw.trim().split(/\s+/);
            if (fields.length < 10)
                continue;
            const major = integer(fields[0]), minor = integer(fields[1]);
            const readsCompleted = integer(fields[3]), sectorsRead = integer(fields[5]);
            const writesCompleted = integer(fields[7]), sectorsWritten = integer(fields[9]);
            const readTimeMs = fields.length > 6 ? integer(fields[6]) : null;
            const writeTimeMs = fields.length > 10 ? integer(fields[10]) : null;
            const ioTimeMs = fields.length > 12 ? integer(fields[12]) : null;
            const name = fields[2];
            if (major === null || minor === null || readsCompleted === null || sectorsRead === null
                || writesCompleted === null || sectorsWritten === null || !name)
                continue;
            result.set(`${major}:${minor}`, { major, minor, name, readsCompleted, sectorsRead, writesCompleted, sectorsWritten,
                readTimeMs, writeTimeMs, ioTimeMs });
        }
        return result;
    }
    CinnaMetrics.parseDiskStats = parseDiskStats;
    function decodeMountField(value) {
        return value.replace(/\\([0-7]{3})/g, (_match, octal) => String.fromCharCode(parseInt(octal, 8)));
    }
    function parseMountInfo(text) {
        const result = [];
        if (!text)
            return result;
        for (const raw of text.split(/\n/)) {
            const line = raw.trim();
            if (!line)
                continue;
            const split = line.indexOf(" - ");
            if (split < 0)
                continue;
            const pre = line.slice(0, split).split(/\s+/), post = line.slice(split + 3).split(/\s+/);
            if (pre.length < 6 || post.length < 2)
                continue;
            const dev = /^(\d+):(\d+)$/.exec(pre[2]);
            if (!dev)
                continue;
            const major = integer(dev[1]), minor = integer(dev[2]);
            if (major === null || minor === null)
                continue;
            // Field 6 holds the per-mount options ("ro,nosuid,..."); the super options after " - " may also say ro.
            const readOnly = pre[5].split(",").includes("ro") || (post[2] ?? "").split(",").includes("ro");
            result.push({ major, minor, mountPoint: decodeMountField(pre[4]), fsType: post[0], source: decodeMountField(post[1]), readOnly });
        }
        return result;
    }
    CinnaMetrics.parseMountInfo = parseMountInfo;
    function parseRootMountInfo(text) {
        const root = parseMountInfo(text).find(item => item.mountPoint === "/");
        return root ? { major: root.major, minor: root.minor, source: root.source, fsType: root.fsType } : null;
    }
    CinnaMetrics.parseRootMountInfo = parseRootMountInfo;
    function displayableMount(mount) {
        if (!mount.mountPoint.startsWith("/"))
            return false;
        if (/^(?:proc|sysfs|devtmpfs|devpts|tmpfs|cgroup2?|securityfs|pstore|debugfs|tracefs|overlay|squashfs|autofs|mqueue|hugetlbfs|fusectl|configfs|efivarfs|ramfs|nsfs)$/i.test(mount.fsType))
            return false;
        if (/^\/(?:proc|sys|dev|run)(?:\/|$)/.test(mount.mountPoint))
            return false;
        return mount.source.startsWith("/dev/") || /^(?:btrfs|ext[234]|xfs|f2fs|bcachefs|zfs)$/i.test(mount.fsType);
    }
    CinnaMetrics.displayableMount = displayableMount;
    function blockDeviceNameFromPath(path) {
        if (!path || !path.startsWith("/dev/"))
            return null;
        const clean = path.replace(/\/+$/, ""), slash = clean.lastIndexOf("/");
        const name = slash >= 0 ? clean.slice(slash + 1) : clean;
        return name || null;
    }
    CinnaMetrics.blockDeviceNameFromPath = blockDeviceNameFromPath;
    /** Resolve a /sys/dev/block or /sys/class/block symlink target back to the kernel block name. */
    function blockDeviceNameFromSysfsPath(path) {
        if (!path)
            return null;
        const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
        if (!parts.length)
            return null;
        const name = parts[parts.length - 1];
        return name && /^[A-Za-z0-9._!+-]+$/.test(name) ? name : null;
    }
    CinnaMetrics.blockDeviceNameFromSysfsPath = blockDeviceNameFromSysfsPath;
    function parentBlockDeviceFromSysfsPath(path, child) {
        if (!path)
            return null;
        const parts = path.replace(/\/+$/, "").split("/").filter(Boolean);
        const at = parts.lastIndexOf(child);
        if (at <= 0)
            return null;
        const parent = parts[at - 1];
        if (!parent || parent === "block" || parent === "virtual" || parent === "devices")
            return null;
        return parent;
    }
    CinnaMetrics.parentBlockDeviceFromSysfsPath = parentBlockDeviceFromSysfsPath;
    function parentBlockDeviceName(name) {
        for (const pattern of [/^(nvme\d+n\d+)p\d+$/, /^(mmcblk\d+)p\d+$/, /^(pmem\d+)p\d+$/,
            /^((?:sd|hd|vd|xvd)[a-z]+)\d+$/, /^(dasd[a-z]+)\d+$/]) {
            const match = pattern.exec(name);
            if (match)
                return match[1];
        }
        return null;
    }
    CinnaMetrics.parentBlockDeviceName = parentBlockDeviceName;
    function resolveRootDiskStat(stats, mount, resolvedSource = null, sysfsDevice = null) {
        if (!mount)
            return null;
        const byMount = stats.get(`${mount.major}:${mount.minor}`);
        if (byMount)
            return byMount;
        const names = [];
        for (const path of [mount.source, resolvedSource]) {
            const name = blockDeviceNameFromPath(path);
            if (name && !names.includes(name))
                names.push(name);
        }
        const sysfsName = blockDeviceNameFromSysfsPath(sysfsDevice);
        if (sysfsName && !names.includes(sysfsName))
            names.push(sysfsName);
        const values = Array.from(stats.values());
        for (const name of names) {
            const exact = values.find(stat => stat.name === name);
            if (exact)
                return exact;
        }
        for (const name of names) {
            const parent = parentBlockDeviceFromSysfsPath(sysfsDevice, name) ?? parentBlockDeviceName(name);
            if (!parent)
                continue;
            const whole = values.find(stat => stat.name === parent);
            if (whole)
                return whole;
        }
        return null;
    }
    CinnaMetrics.resolveRootDiskStat = resolveRootDiskStat;
    function calculateDiskRate(previous, current, elapsedSeconds) {
        const unavailable = { readBytesPerSecond: null, writeBytesPerSecond: null, readsPerSecond: null, writesPerSecond: null,
            utilizationPercent: null, readLatencyMs: null, writeLatencyMs: null };
        if (!previous || !Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0 || previous.major !== current.major || previous.minor !== current.minor)
            return unavailable;
        const dr = current.readsCompleted - previous.readsCompleted, dw = current.writesCompleted - previous.writesCompleted;
        const dsr = current.sectorsRead - previous.sectorsRead, dsw = current.sectorsWritten - previous.sectorsWritten;
        if ([dr, dw, dsr, dsw].some(value => value < 0 || !Number.isFinite(value)))
            return unavailable;
        let utilizationPercent = null;
        if (previous.ioTimeMs !== null && current.ioTimeMs !== null) {
            const dio = current.ioTimeMs - previous.ioTimeMs;
            if (Number.isFinite(dio) && dio >= 0)
                utilizationPercent = Math.min(100, Math.max(0, dio / (elapsedSeconds * 10)));
        }
        const readTimeDelta = previous.readTimeMs !== null && current.readTimeMs !== null ? current.readTimeMs - previous.readTimeMs : null;
        const writeTimeDelta = previous.writeTimeMs !== null && current.writeTimeMs !== null ? current.writeTimeMs - previous.writeTimeMs : null;
        const readLatencyMs = dr > 0 && readTimeDelta !== null && readTimeDelta >= 0 ? readTimeDelta / dr : null;
        const writeLatencyMs = dw > 0 && writeTimeDelta !== null && writeTimeDelta >= 0 ? writeTimeDelta / dw : null;
        return { readBytesPerSecond: dsr * 512 / elapsedSeconds, writeBytesPerSecond: dsw * 512 / elapsedSeconds,
            readsPerSecond: dr / elapsedSeconds, writesPerSecond: dw / elapsedSeconds, utilizationPercent, readLatencyMs, writeLatencyMs };
    }
    CinnaMetrics.calculateDiskRate = calculateDiskRate;
    function displayableDiskDevice(name) { return !/^(?:loop|ram|zram|fd|sr)\d/i.test(name); }
    CinnaMetrics.displayableDiskDevice = displayableDiskDevice;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    function parseHwmonValue(kind, text) {
        const raw = CinnaMetrics.integer(text);
        if (raw === null)
            return null; // In particular, an empty file is NOT a zero.
        if (kind === "temperature") {
            const value = raw / 1000;
            return value < -273.15 || value > 1000 ? null : value;
        }
        if (kind === "fan")
            return raw < 0 || raw > 1000000 ? null : raw; // zero RPM is valid
        if (kind === "voltage") {
            const value = raw / 1000; // hwmon ABI: millivolts
            return Math.abs(value) > 100000 ? null : value;
        }
        if (kind === "current") {
            const value = raw / 1000; // milliamps
            return Math.abs(value) > 1000000 ? null : value;
        }
        if (kind === "power") {
            const value = raw / 1000000; // microwatts
            return Math.abs(value) > 1000000000 ? null : value;
        }
        if (kind === "energy") {
            const value = raw / 1000000; // microjoules
            return Math.abs(value) > 1e15 ? null : value;
        }
        if (kind === "humidity") {
            const value = raw / 1000; // hwmon ABI: milli-percent
            return value < 0 || value > 100 ? null : value;
        }
        // freqN_input is exposed in hertz by the hwmon ABI; normalize to MHz for UI/metrics.
        return raw < 0 || raw > 1e15 ? null : raw / 1000000;
    }
    CinnaMetrics.parseHwmonValue = parseHwmonValue;
    /** A limit attribute; firmware that reports 0 (or less) for a limit means "not provided", not "0 °C/0 RPM". */
    function hwmonLimit(kind, text) {
        if (text === null)
            return undefined;
        const value = parseHwmonValue(kind, text);
        return value !== null && value > 0 ? value : undefined;
    }
    CinnaMetrics.hwmonLimit = hwmonLimit;
    /**
     * fam15h_power misreports package power on Bristol Ridge APUs: ~0.1 W idle and
     * ~0.25 W at full load on a 65 W part. The whole package can never draw under
     * 1% of its TDP (power1_crit), so such a channel is broken, not low. Other
     * chips are left alone: small values are normal for NVMe or battery rails.
     */
    function brokenPackagePower(chip, kind, value, critical) {
        return kind === "power" && chip === "fam15h_power" && value !== null && critical !== undefined && value < critical * 0.01;
    }
    CinnaMetrics.brokenPackagePower = brokenPackagePower;
    function sensorMeasurementFromName(name) {
        const match = /^(temp|fan|in|curr|power|energy|freq|humidity)(\d+)_(input|average)$/.exec(name);
        if (!match)
            return null;
        const kinds = { temp: "temperature", fan: "fan", in: "voltage", curr: "current",
            power: "power", energy: "energy", freq: "frequency", humidity: "humidity" };
        const item = match[3];
        // Only voltage/current/power commonly define *_average in the standard ABI. Ignore strange average aliases elsewhere.
        if (item === "average" && !/^(?:in|curr|power)$/.test(match[1]))
            return null;
        return { kind: kinds[match[1]], prefix: match[1], index: Number(match[2]), item };
    }
    CinnaMetrics.sensorMeasurementFromName = sensorMeasurementFromName;
    function sensorIndexFromInputName(name) {
        const parsed = sensorMeasurementFromName(name);
        return parsed && parsed.item === "input" ? { kind: parsed.kind, prefix: parsed.prefix, index: parsed.index } : null;
    }
    CinnaMetrics.sensorIndexFromInputName = sensorIndexFromInputName;
    function sensorUnitForKind(kind) {
        return kind === "temperature" ? "celsius" : kind === "fan" ? "rpm" : kind === "voltage" ? "volts"
            : kind === "current" ? "amps" : kind === "power" ? "watts" : kind === "energy" ? "joules"
                : kind === "humidity" ? "percent" : "megahertz";
    }
    CinnaMetrics.sensorUnitForKind = sensorUnitForKind;
    function stableHwmonDevicePath(path) { return path.replace(/\/hwmon\/hwmon\d+$/, ""); }
    CinnaMetrics.stableHwmonDevicePath = stableHwmonDevicePath;
    function hwmonSensorId(chip, device, stem) {
        return `hwmon:${encodeURIComponent(chip)}:${encodeURIComponent(device)}:${stem}`;
    }
    CinnaMetrics.hwmonSensorId = hwmonSensorId;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    class SensorRegistry {
        constructor() {
            this.sensors = new Map();
        }
        replaceProviderSensors(providerId, definitions) {
            for (const [id, sensor] of this.sensors) {
                if (sensor.providerId === providerId)
                    this.sensors.delete(id);
            }
            for (const definition of definitions) {
                this.sensors.set(definition.id, definition);
            }
        }
        getByProvider(providerId) {
            return Array.from(this.sensors.values()).filter((sensor) => sensor.providerId === providerId);
        }
        getAll() {
            return Array.from(this.sensors.values());
        }
    }
    CinnaMetrics.SensorRegistry = SensorRegistry;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    function cpuTemperatureScore(sensor) {
        if (sensor.kind !== "temperature")
            return -1;
        const chip = sensor.group.toLowerCase().replace(/-/g, "_");
        const label = sensor.label.toLowerCase();
        // ACPI, NVMe, Wi-Fi, DIMM and GPU are never silently substituted for CPU.
        if (!/^(coretemp|k10temp|k8temp|zenpower|via_cputemp|peci_cputemp|cpu_thermal)(_|$)/.test(chip))
            return -1;
        if (/tcontrol|tthrottle|tjmax/.test(label))
            return -1;
        if (/package/.test(label))
            return 150;
        if (/tdie|^die$/.test(label))
            return 140;
        if (/tctl/.test(label))
            return 120;
        if (/core/.test(label))
            return 80;
        return 60;
    }
    CinnaMetrics.cpuTemperatureScore = cpuTemperatureScore;
    function pickPrimaryTemperature(readings, selected = "auto") {
        if (selected !== "auto")
            return readings.find(reading => reading.sensor.id === selected && reading.sensor.kind === "temperature") ?? null;
        return readings.filter(reading => reading.status === "ok" && reading.value !== null && cpuTemperatureScore(reading.sensor) >= 0)
            .slice().sort((a, b) => cpuTemperatureScore(b.sensor) - cpuTemperatureScore(a.sensor)
            || b.value - a.value || a.sensor.id.localeCompare(b.sensor.id))[0] ?? null;
    }
    CinnaMetrics.pickPrimaryTemperature = pickPrimaryTemperature;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    const DEFER_RETRY_MS = 165;
    /** Compositor animations last well under a second; a flag held longer is stuck. */
    const MAX_DEFER_MS = 3000;
    /** Usage and rates are differences: over a fraction of a second they are mostly
     * noise. Never measure a shorter window than the shortest selectable interval. */
    const MIN_WINDOW_MS = 1000;
    /** Exactly one sample in flight. UI interactions never trigger sampling. */
    class SamplingLoop {
        constructor(host, sample, consume, fail, shouldDefer = () => false) {
            this.host = host;
            this.sample = sample;
            this.consume = consume;
            this.fail = fail;
            this.shouldDefer = shouldDefer;
            this.timer = null;
            this.stopped = true;
            this.inFlight = false;
            this.generation = 0;
            this.interval = 1000;
            this.startedAt = -Infinity;
            this.followupMs = null;
            this.deferredSince = null;
        }
        /** An optional one-shot startup follow-up establishes delta-based
         * metrics quickly without changing the steady-state refresh interval. */
        start(seconds = 1, startupFollowupMs = 0) {
            if (!this.stopped)
                return;
            this.interval = this.normalize(seconds);
            this.followupMs = Number.isFinite(startupFollowupMs) && startupFollowupMs > 0
                ? Math.max(100, Math.min(1000, Math.round(startupFollowupMs))) : null;
            this.stopped = false;
            void this.tick();
        }
        setInterval(seconds) {
            this.interval = this.normalize(seconds);
            if (this.stopped || this.inFlight)
                return;
            if (this.timer !== null) {
                this.host.cancel(this.timer);
                this.timer = null;
            }
            this.schedule(this.interval, () => { void this.tick(); });
        }
        /** Brings the next sample forward (popup opened, source changed). It never
         * adds one: a sample already in flight is followed by the early one. */
        sampleSoon(delayMs = 100) {
            if (this.stopped)
                return;
            const delay = Math.max(delayMs, this.startedAt + MIN_WINDOW_MS - this.host.now());
            if (this.inFlight || this.timer === null) {
                this.followupMs = delay;
                return;
            }
            this.host.cancel(this.timer);
            this.timer = null;
            this.schedule(delay, () => { void this.tick(); });
        }
        stop() {
            this.stopped = true;
            this.generation++;
            this.inFlight = false;
            if (this.timer !== null) {
                this.host.cancel(this.timer);
                this.timer = null;
            }
        }
        mustDefer() {
            if (!this.shouldDefer()) {
                this.deferredSince = null;
                return false;
            }
            const now = this.host.now();
            if (this.deferredSince === null)
                this.deferredSince = now;
            return now - this.deferredSince < MAX_DEFER_MS;
        }
        normalize(seconds) { return 1000 * Math.min(10, Math.max(1, Number.isFinite(seconds) ? seconds : 1)); }
        schedule(delay, callback) {
            this.timer = this.host.schedule(delay, () => {
                this.timer = null;
                callback();
            });
        }
        async tick() {
            if (this.stopped || this.inFlight)
                return;
            if (this.mustDefer()) {
                this.schedule(DEFER_RETRY_MS, () => { void this.tick(); });
                return;
            }
            const generation = this.generation;
            this.inFlight = true;
            const start = this.startedAt = this.host.now();
            let result;
            try {
                result = { value: await this.sample() };
            }
            catch (error) {
                result = { error };
            }
            if (generation !== this.generation || this.stopped)
                return;
            this.finish(result, start);
        }
        finish(result, start) {
            if (this.stopped)
                return;
            if (this.mustDefer()) {
                const generation = this.generation;
                this.schedule(DEFER_RETRY_MS, () => {
                    if (generation === this.generation && !this.stopped)
                        this.finish(result, start);
                });
                return;
            }
            try {
                if (this.stopped)
                    return;
                if ("error" in result)
                    this.fail(result.error);
                else {
                    try {
                        this.consume(result.value);
                    }
                    catch (error) {
                        this.fail(error);
                    }
                }
            }
            finally {
                this.inFlight = false;
                if (!this.stopped) {
                    const followup = this.followupMs;
                    this.followupMs = null;
                    const duration = Math.max(0, this.host.now() - start);
                    // Keep a stable cadence when sampling is fast, but never try to catch up
                    // aggressively after an overrun. A slow driver should reduce refresh
                    // frequency rather than push Cinnamon into a near-continuous loop.
                    const steadyDelay = duration >= this.interval ? this.interval : Math.max(100, this.interval - duration);
                    const delay = followup ?? steadyDelay;
                    this.schedule(delay, () => { void this.tick(); });
                }
            }
        }
    }
    CinnaMetrics.SamplingLoop = SamplingLoop;
})(CinnaMetrics || (CinnaMetrics = {}));
// All GObject access is isolated here; the core/providers use SystemReader.
var CinnaMetrics;
(function (CinnaMetrics) {
    const Gio = imports.gi.Gio;
    const GLib = imports.gi.GLib;
    const ByteArray = imports.byteArray;
    const MainloopIO = imports.mainloop;
    /** 2.5 s of a responsive main loop. */
    const DEADLINE_TICK_MS = 500, DEADLINE_TICKS = 5;
    /** Kernel text can carry raw bytes (a mount or volume named in Latin-1). The
     * strict decoder rejects the whole file; replace only what is not UTF-8. */
    function decodeText(bytes) {
        try {
            return ByteArray.toString(bytes);
        }
        catch (_) {
            return new TextDecoder().decode(bytes);
        }
    }
    /**
     * GIO reader with bounded concurrency and lossless backpressure.
     *
     * The old implementation rejected requests when 24 operations were already
     * pending. On sensor-heavy systems this could create false N/D readings. The
     * queue below limits active kernel/GIO work while keeping additional reads
     * queued. Timed-out keys are quarantined briefly so a misbehaving driver
     * cannot monopolize the queue.
     */
    class FileReader {
        constructor() {
            this.disposed = false;
            this.pending = new Map();
            this.cancelers = new Set();
            this.backoff = new Map();
            this.queue = [];
            this.activeWorkers = 0;
            this.maxWorkers = 12;
        }
        drain() {
            if (this.disposed)
                return;
            while (this.activeWorkers < this.maxWorkers && this.queue.length) {
                const job = this.queue.shift();
                if (job.cancelled)
                    continue;
                job.started = true;
                this.activeWorkers++;
                job.run();
            }
        }
        request(key, fallback, launch) {
            const now = this.monotonicSeconds();
            const blockedUntil = this.backoff.get(key) ?? 0;
            if (blockedUntil > now || this.disposed)
                return Promise.resolve(fallback);
            if (blockedUntil && blockedUntil <= now)
                this.backoff.delete(key);
            const existing = this.pending.get(key);
            if (existing)
                return existing;
            let resolvePromise;
            const promise = new Promise(resolve => { resolvePromise = resolve; });
            this.pending.set(key, promise);
            const cancellable = new Gio.Cancellable();
            let settled = false;
            let workerReleased = false;
            let timeout = null;
            let cancelHook = null;
            let job;
            const releaseWorker = () => {
                if (!job.started || workerReleased)
                    return;
                workerReleased = true;
                this.activeWorkers = Math.max(0, this.activeWorkers - 1);
                this.drain();
            };
            const settle = (value) => {
                if (settled)
                    return;
                settled = true;
                this.pending.delete(key);
                if (timeout !== null) {
                    MainloopIO.source_remove(timeout);
                    timeout = null;
                }
                this.cancelers.delete(cancel);
                cancelHook = null;
                resolvePromise(value);
                releaseWorker();
            };
            const cancel = () => {
                if (settled)
                    return;
                job.cancelled = true;
                if (job.started) {
                    try {
                        cancelHook?.();
                    }
                    catch (_) { /* best effort */ }
                    try {
                        cancellable.cancel();
                    }
                    catch (_) { /* best effort */ }
                }
                settle(fallback);
            };
            const complete = (value) => settle(value);
            job = {
                started: false,
                cancelled: false,
                run: () => {
                    if (this.disposed || job.cancelled) {
                        settle(fallback);
                        return;
                    }
                    // Deadline in main-loop ticks, not in elapsed time. When Cinnamon itself
                    // freezes (theme change, resume), a finished read is still waiting to be
                    // delivered; an elapsed deadline would run first and quarantine the file.
                    let ticks = DEADLINE_TICKS;
                    timeout = MainloopIO.timeout_add(DEADLINE_TICK_MS, () => {
                        if (--ticks > 0)
                            return GLib.SOURCE_CONTINUE;
                        timeout = null;
                        this.backoff.set(key, this.monotonicSeconds() + 60);
                        try {
                            cancelHook?.();
                        }
                        catch (_) { /* best effort */ }
                        try {
                            cancellable.cancel();
                        }
                        catch (_) { /* best effort */ }
                        // Release the worker immediately. A cancelled kernel callback may
                        // arrive later; settle() is idempotent and the key is quarantined.
                        settle(fallback);
                        return GLib.SOURCE_REMOVE;
                    });
                    try {
                        launch(cancellable, complete, hook => { cancelHook = hook; });
                    }
                    catch (_) {
                        complete(fallback);
                    }
                }
            };
            this.cancelers.add(cancel);
            this.queue.push(job);
            this.drain();
            return promise;
        }
        readText(path) {
            return this.request(`read:${path}`, null, (cancellable, complete) => {
                Gio.File.new_for_path(path).load_contents_async(cancellable, (file, result) => {
                    try {
                        const [ok, bytes] = file.load_contents_finish(result);
                        complete(ok ? decodeText(bytes) : null);
                    }
                    catch (_) {
                        complete(null);
                    }
                });
            });
        }
        readLink(path) {
            return this.request(`link:${path}`, null, (cancellable, complete) => {
                Gio.File.new_for_path(path).query_info_async("standard::is-symlink,standard::symlink-target", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                    try {
                        const info = file.query_info_finish(result);
                        if (!info.get_is_symlink() || !info.has_attribute("standard::symlink-target")) {
                            complete(null);
                            return;
                        }
                        const target = info.get_symlink_target();
                        complete(target ? GLib.canonicalize_filename(target, GLib.path_get_dirname(path)) : null);
                    }
                    catch (_) {
                        complete(null);
                    }
                });
            });
        }
        queryFilesystem(path) {
            return this.request(`filesystem:${path}`, null, (cancellable, complete) => {
                const file = Gio.File.new_for_path(path);
                file.query_filesystem_info_async("filesystem::size,filesystem::free,filesystem::used", GLib.PRIORITY_DEFAULT, cancellable, (source, result) => {
                    try {
                        const info = source.query_filesystem_info_finish(result);
                        const total = Number(info.get_attribute_uint64("filesystem::size"));
                        const free = Number(info.get_attribute_uint64("filesystem::free"));
                        const used = info.has_attribute("filesystem::used") ? Number(info.get_attribute_uint64("filesystem::used")) : NaN;
                        complete(Number.isFinite(total) && Number.isFinite(free) && total >= 0 && free >= 0
                            ? { totalBytes: total, freeBytes: Math.min(total, free),
                                ...(Number.isFinite(used) && used >= 0 && used <= total ? { usedBytes: used } : {}) } : null);
                    }
                    catch (_) {
                        complete(null);
                    }
                });
            });
        }
        listFileNames(path) {
            return this.request(`list:${path}`, [], (cancellable, complete) => {
                Gio.File.new_for_path(path).enumerate_children_async("standard::name", Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                    let enumerator;
                    try {
                        enumerator = file.enumerate_children_finish(result);
                    }
                    catch (_) {
                        complete([]);
                        return;
                    }
                    const names = [];
                    const finish = (success) => {
                        try {
                            enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (source, res) => {
                                try {
                                    source.close_finish(res);
                                }
                                catch (_) { /* best effort */ }
                            });
                        }
                        catch (_) { /* already closed */ }
                        complete(success ? names.sort() : []);
                    };
                    const next = () => {
                        try {
                            enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable, (source, res) => {
                                try {
                                    const batch = source.next_files_finish(res);
                                    if (!batch || batch.length === 0) {
                                        finish(true);
                                        return;
                                    }
                                    for (const info of batch)
                                        names.push(info.get_name());
                                    next();
                                }
                                catch (_) {
                                    finish(false);
                                }
                            });
                        }
                        catch (_) {
                            finish(false);
                        }
                    };
                    next();
                });
            });
        }
        runCommand(argv) {
            if (!argv.length || this.disposed)
                return Promise.resolve(null);
            const key = `cmd:${argv.join("\u0000")}`;
            return this.request(key, null, (cancellable, complete, onCancel) => {
                try {
                    // Gio searches PATH itself; no separate synchronous lookup is needed.
                    const proc = Gio.Subprocess.new([...argv], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
                    // Cancelling communicate/wait does not guarantee process termination.
                    // force_exit() prevents a wedged nvidia-smi/helper surviving timeout,
                    // applet removal or Cinnamon shutdown. It is idempotently guarded by
                    // the request lifecycle, so normal completion never kills the process.
                    onCancel(() => { try {
                        proc.force_exit();
                    }
                    catch (_) { /* already exited */ } });
                    proc.communicate_utf8_async(null, cancellable, (source, result) => {
                        try {
                            const [ok, stdout] = source.communicate_utf8_finish(result);
                            complete(ok && source.get_successful() ? String(stdout ?? "") : null);
                        }
                        catch (_) {
                            complete(null);
                        }
                    });
                }
                catch (_) {
                    // Optional helpers such as nvidia-smi are absent on most systems:
                    // wait long before trying to start them again.
                    this.backoff.set(key, this.monotonicSeconds() + 3600);
                    complete(null);
                }
            });
        }
        monotonicSeconds() { return GLib.get_monotonic_time() / 1000000; }
        dispose() {
            if (this.disposed)
                return;
            this.disposed = true;
            for (const cancel of Array.from(this.cancelers))
                cancel();
            this.queue.length = 0;
            this.backoff.clear();
            this.pending.clear();
        }
    }
    CinnaMetrics.FileReader = FileReader;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    class CpuProvider {
        constructor(reader) {
            this.reader = reader;
            this.previous = null;
            this.frequencySources = new Map();
            this.frequencies = new Map();
            this.frequenciesAt = -Infinity;
        }
        async readCpuFrequency(coreId) {
            const base = `/sys/devices/system/cpu/${coreId}/cpufreq`;
            const cached = this.frequencySources.get(coreId);
            if (cached) {
                const resolved = await CinnaMetrics.readFirstTelemetryNumber(this.reader, [
                    { path: cached.path, scale: 1 / 1000, min: 0.001, max: 100000, quality: cached.quality, source: cached.source }
                ]);
                if (resolved)
                    return { mhz: resolved.value, source: resolved.provenance };
                this.frequencySources.delete(coreId);
            }
            const candidates = [
                { path: `${base}/cpuinfo_cur_freq`, quality: "direct", source: "cpufreq:cpuinfo_cur_freq" },
                { path: `${base}/cpuinfo_avg_freq`, quality: "direct", source: "cpufreq:cpuinfo_avg_freq" },
                { path: `${base}/scaling_cur_freq`, quality: "fallback", source: "cpufreq:scaling_cur_freq" }
            ];
            for (const candidate of candidates) {
                const resolved = await CinnaMetrics.readFirstTelemetryNumber(this.reader, [
                    { path: candidate.path, scale: 1 / 1000, min: 0.001, max: 100000, quality: candidate.quality, source: candidate.source }
                ]);
                if (!resolved)
                    continue;
                this.frequencySources.set(coreId, candidate);
                return { mhz: resolved.value, source: resolved.provenance };
            }
            return { mhz: null, source: null };
        }
        async sample(frequenciesNeeded = true) {
            // Observer effect: a burst of reads wakes the cores and the governor ramps
            // them within milliseconds, so a frequency read after it reports the
            // applet's own boost (3.6 GHz on a CPU idling at 1.4 GHz). Read only
            // /proc/stat (core list) before the frequencies, and everything else later.
            const text = await this.reader.readText("/proc/stat");
            if (text === null) {
                this.previous = null;
                return null;
            }
            const current = CinnaMetrics.parseProcStatAll(text);
            if (!current.has("cpu")) {
                this.previous = null;
                return null;
            }
            const previous = this.previous;
            this.previous = current;
            const last = previous?.get("cpu");
            const ids = Array.from(current.keys()).filter(id => /^cpu\d+$/.test(id))
                .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
            const active = new Set(ids);
            for (const id of Array.from(this.frequencySources.keys()))
                if (!active.has(id))
                    this.frequencySources.delete(id);
            const now = this.reader.monotonicSeconds();
            const reuse = !frequenciesNeeded && now - this.frequenciesAt < CinnaMetrics.BACKGROUND_REFRESH_SECONDS && ids.every(id => this.frequencies.has(id));
            const sysfs = reuse ? ids.map(id => this.frequencies.get(id)) : await CinnaMetrics.mapLimit(ids, 6, id => this.readCpuFrequency(id));
            const [loadText, uptimeText, cpuInfo] = await Promise.all([
                this.reader.readText("/proc/loadavg"), this.reader.readText("/proc/uptime"),
                sysfs.some(item => item.mhz === null) ? this.reader.readText("/proc/cpuinfo") : Promise.resolve(null)
            ]);
            const procFrequencies = CinnaMetrics.parseCpuFrequencies(cpuInfo);
            const frequencies = new Map();
            const cores = ids.map((id, index) => {
                const fallback = procFrequencies.get(id) ?? null;
                const frequency = sysfs[index].mhz === null && fallback !== null && Number.isFinite(fallback) && fallback > 0
                    ? { mhz: fallback, source: { source: "/proc/cpuinfo", quality: "fallback" } } : sysfs[index];
                frequencies.set(id, frequency);
                return { id, label: `CPU ${id.slice(3)}`,
                    percent: previous?.has(id) ? CinnaMetrics.calculateCpuPercent(previous.get(id), current.get(id)) : null,
                    frequencyMHz: frequency.mhz, frequencySource: frequency.source };
            });
            const availableFrequencies = cores.map(core => core.frequencyMHz)
                .filter((value) => value !== null && value !== undefined && Number.isFinite(value));
            if (!reuse) {
                this.frequencies = frequencies;
                this.frequenciesAt = now;
            }
            const load = CinnaMetrics.parseLoadAverage(loadText);
            return { percent: last ? CinnaMetrics.calculateCpuPercent(last, current.get("cpu")) : null, cores,
                frequencyAverageMHz: availableFrequencies.length ? availableFrequencies.reduce((sum, value) => sum + value, 0) / availableFrequencies.length : null,
                load1: load?.one ?? null, load5: load?.five ?? null, load15: load?.fifteen ?? null,
                uptimeSeconds: CinnaMetrics.parseUptimeSeconds(uptimeText) };
        }
    }
    CinnaMetrics.CpuProvider = CpuProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    class MemoryProvider {
        constructor(reader) {
            this.reader = reader;
        }
        async sample() {
            const text = await this.reader.readText("/proc/meminfo");
            return text === null ? null : CinnaMetrics.parseMemInfo(text);
        }
    }
    CinnaMetrics.MemoryProvider = MemoryProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    class NetworkProvider {
        constructor(reader) {
            this.reader = reader;
            this.previous = new Map();
            this.physicalCache = new Map();
            this.capabilityCache = new Map();
        }
        async sample(selection = "auto") {
            const [{ text, time: now }, ipv4, ipv6, wirelessText] = await Promise.all([CinnaMetrics.readCounter(this.reader, "/proc/net/dev"),
                this.reader.readText("/proc/net/route"), this.reader.readText("/proc/net/ipv6_route"), this.reader.readText("/proc/net/wireless")]);
            if (text === null) {
                this.previous.clear();
                return null;
            }
            const counters = CinnaMetrics.parseNetDev(text);
            const wireless = CinnaMetrics.parseProcNetWireless(wirelessText);
            const interfaces = await CinnaMetrics.mapLimit(Array.from(counters.entries()), 4, async ([name, value]) => {
                const [stateText, indexText, speedText] = await Promise.all([this.reader.readText(`/sys/class/net/${name}/operstate`),
                    this.reader.readText(`/sys/class/net/${name}/ifindex`), this.reader.readText(`/sys/class/net/${name}/speed`)]);
                const index = indexText?.trim() ?? "";
                let cached = this.physicalCache.get(name);
                if (!cached || cached.index !== index || now - cached.checked >= 30) {
                    const [device, radio] = await Promise.all([this.reader.readLink(`/sys/class/net/${name}/device`),
                        this.reader.readLink(`/sys/class/net/${name}/phy80211`)]);
                    cached = { value: device !== null, radio: radio !== null, index, checked: now };
                    this.physicalCache.set(name, cached);
                }
                const previous = this.previous.get(name);
                const rate = previous && previous.index === index ? CinnaMetrics.calculateNetworkRate(previous.counters, value, now - previous.time)
                    : { rx: null, tx: null };
                this.previous.set(name, { counters: value, index, time: now });
                const rawSpeed = speedText === null ? NaN : Number(speedText.trim());
                const speedMbps = Number.isFinite(rawSpeed) && rawSpeed > 0 && rawSpeed < 10000000 ? rawSpeed : null;
                const radio = wireless.get(name);
                const oldCapability = this.capabilityCache.get(name);
                const sameInterface = oldCapability?.index === index;
                const capability = {
                    index,
                    wireless: Boolean((sameInterface && oldCapability?.wireless) || cached.radio || radio),
                    speed: Boolean((sameInterface && oldCapability?.speed) || speedMbps !== null)
                };
                this.capabilityCache.set(name, capability);
                return { name, index, physical: cached.value, state: stateText?.trim() ?? "unknown", ...value,
                    rxBytesPerSecond: rate.rx, txBytesPerSecond: rate.tx, speedMbps, speedCapable: capability.speed, wireless: capability.wireless,
                    wirelessSignalDbm: radio?.signalDbm ?? null, wirelessQualityPercent: radio?.qualityPercent ?? null,
                    wirelessQualityEstimated: radio?.qualityPercent !== null && radio?.qualityPercent !== undefined };
            });
            for (const name of Array.from(this.previous.keys()))
                if (!counters.has(name)) {
                    this.previous.delete(name);
                    this.physicalCache.delete(name);
                    this.capabilityCache.delete(name);
                }
            interfaces.sort((a, b) => a.name.localeCompare(b.name));
            return CinnaMetrics.aggregateNetwork(interfaces, CinnaMetrics.selectNetworkInterfaces(interfaces, CinnaMetrics.parseDefaultRoutes(ipv4, ipv6), selection));
        }
    }
    CinnaMetrics.NetworkProvider = NetworkProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    /**
     * Same convention as df(1): used = blocks in use, percent = used / (used + available).
     * Root-reserved free blocks are neither "used" nor available, so total - available
     * would overstate usage (by ~5 points on a default ext4).
     */
    function filesystemUsage(info) {
        if (!info)
            return { used: null, percent: null };
        const total = info.totalBytes, free = info.freeBytes;
        const used = info.usedBytes !== undefined ? Math.max(0, Math.min(total, info.usedBytes)) : Math.max(0, Math.min(total, total - free));
        const denominator = used + free;
        return { used, percent: denominator > 0 ? Math.min(100, used / denominator * 100) : null };
    }
    CinnaMetrics.filesystemUsage = filesystemUsage;
    function byIdPriority(alias) {
        if (/^(?:wwn-|nvme-eui\.|nvme-uuid\.|dm-uuid-)/.test(alias))
            return 0;
        if (/^(?:ata-|scsi-)/.test(alias))
            return 1;
        if (/^(?:usb-|mmc-)/.test(alias))
            return 2;
        if (/^dm-name-/.test(alias))
            return 3;
        return 10;
    }
    function stableSysfsBlockId(link, name, parentName, partition, nsid) {
        if (!link)
            return `kernel:${name}`; // last-resort identity when the kernel exposes no topology/alias
        let base = link.replace(/\/+$/, "");
        const blockAt = base.indexOf("/block/");
        if (blockAt >= 0)
            base = base.slice(0, blockAt);
        else if (/^nvme\d+n\d+(?:p\d+)?$/.test(name)) {
            base = base.replace(/\/nvme\/nvme\d+\/nvme\d+n\d+(?:\/nvme\d+n\d+p\d+)?$/, "/nvme");
        }
        else {
            const tail = `/${name}`;
            if (base.endsWith(tail))
                base = base.slice(0, -tail.length);
            if (parentName && base.endsWith(`/${parentName}`))
                base = base.slice(0, -(parentName.length + 1));
        }
        base = base.replace(/^\/sys\/devices\//, "");
        const namespace = nsid ? `:ns${CinnaMetrics.safeText(nsid, "").replace(/[^A-Za-z0-9._-]+/g, "-")}` : "";
        const part = partition ? `:part${partition}` : "";
        return `sysfs:${base || link}${namespace}${part}`;
    }
    class StorageProvider {
        constructor(reader) {
            this.reader = reader;
            this.previous = new Map();
            this.previousTime = null;
            this.topology = new Map();
            this.incarnations = new Map();
            this.mountDevices = new Map();
            this.mountFilesystems = new Map();
            this.blockAliases = new Map();
            this.blockAliasesAt = -Infinity;
        }
        requestRescan() {
            this.topology.clear();
            this.incarnations.clear();
            this.mountDevices.clear();
            this.mountFilesystems.clear();
            this.blockAliases.clear();
            this.blockAliasesAt = -Infinity;
            // A manual/hotplug rescan establishes fresh diskstats baselines rather than
            // comparing a potentially different device incarnation with old counters.
            this.previous.clear();
            this.previousTime = null;
        }
        async discoverBlockAliases(now, force = false) {
            if (!force && now - this.blockAliasesAt < 60)
                return this.blockAliases;
            const root = "/dev/disk/by-id";
            const names = await this.reader.listFileNames(root);
            const pairs = await CinnaMetrics.mapLimit(names, 6, async (alias) => {
                const target = await this.reader.readLink(`${root}/${alias}`);
                return { alias, device: CinnaMetrics.pathBasename(target) };
            });
            const next = new Map();
            for (const pair of pairs) {
                if (!pair.device)
                    continue;
                const old = next.get(pair.device);
                if (!old || byIdPriority(pair.alias) < byIdPriority(old) || (byIdPriority(pair.alias) === byIdPriority(old) && pair.alias < old))
                    next.set(pair.device, pair.alias);
            }
            this.blockAliases = next;
            this.blockAliasesAt = now;
            return this.blockAliases;
        }
        async blockIncarnation(name) {
            const link = await this.reader.readLink(`/sys/class/block/${name}`);
            const parent = CinnaMetrics.parentBlockDeviceName(name);
            // diskseq is a kernel-provided incarnation counter specifically useful for
            // detecting removal/re-addition when the same sda/sdb and major:minor are
            // reused. Partitions commonly inherit the whole-disk sequence, so fall back
            // to the parent when the partition itself does not expose it.
            const direct = CinnaMetrics.safeText((await this.reader.readText(`/sys/class/block/${name}/diskseq`)) ?? "", "");
            const inherited = !direct && parent
                ? CinnaMetrics.safeText((await this.reader.readText(`/sys/class/block/${parent}/diskseq`)) ?? "", "") : "";
            const diskseq = direct || inherited;
            const token = diskseq ? `diskseq:${diskseq}|${link ?? name}` : `sysfs:${link ?? name}`;
            return { token, link };
        }
        async blockTopology(name, now, stableAlias, incarnation) {
            const cached = this.topology.get(name);
            if (cached && cached.incarnation === incarnation.token && now - cached.checkedAt < 60
                && (!stableAlias || cached.stableId === `by-id:${stableAlias}`))
                return cached;
            const link = incarnation.link;
            const namedParent = CinnaMetrics.parentBlockDeviceName(name);
            const sysfsParent = CinnaMetrics.parentBlockDeviceFromSysfsPath(link, name);
            const parentName = namedParent ?? (link?.includes("/block/") ? sysfsParent : null);
            let displayName = null, dmUuid = null;
            if (/^dm-\d+$/.test(name)) {
                const [nameText, uuidText] = await Promise.all([
                    this.reader.readText(`/sys/class/block/${name}/dm/name`), this.reader.readText(`/sys/class/block/${name}/dm/uuid`)
                ]);
                displayName = CinnaMetrics.safeText(nameText ?? "", "") || null;
                dmUuid = CinnaMetrics.safeText(uuidText ?? "", "") || null;
            }
            const [partitionText, nsidText] = await Promise.all([
                this.reader.readText(`/sys/class/block/${name}/partition`),
                this.reader.readText(`/sys/class/block/${parentName ?? name}/nsid`)
            ]);
            const partition = CinnaMetrics.safeText(partitionText ?? "", "") || null;
            const nsid = CinnaMetrics.safeText(nsidText ?? "", "") || null;
            const stableId = stableAlias ? `by-id:${stableAlias}` : dmUuid ? `dm-uuid:${dmUuid}`
                : stableSysfsBlockId(link, name, parentName, partition, nsid);
            const value = { parentName, displayName, stableId, incarnation: incarnation.token, checkedAt: now };
            this.topology.set(name, value);
            return value;
        }
        async resolveMountDevice(major, minor, now, force = false) {
            const key = `${major}:${minor}`;
            const cached = this.mountDevices.get(key);
            if (!force && cached && now - cached.checkedAt < 30)
                return cached;
            const sysfsPath = await this.reader.readLink(`/sys/dev/block/${key}`);
            const value = { sysfsPath, name: CinnaMetrics.blockDeviceNameFromSysfsPath(sysfsPath), checkedAt: now };
            this.mountDevices.set(key, value);
            return value;
        }
        async filesystemInfo(path, now, root) {
            if (path === "/")
                return root;
            const cached = this.mountFilesystems.get(path);
            if (cached && now - cached.checkedAt < 30)
                return cached.info;
            const info = await this.reader.queryFilesystem(path);
            this.mountFilesystems.set(path, { info, checkedAt: now });
            return info;
        }
        async sample() {
            const now = this.reader.monotonicSeconds();
            const [{ text: diskText, time: countedAt }, mountText, filesystem] = await Promise.all([
                CinnaMetrics.readCounter(this.reader, "/proc/diskstats"), this.reader.readText("/proc/self/mountinfo"), this.reader.queryFilesystem("/")
            ]);
            const stats = CinnaMetrics.parseDiskStats(diskText);
            // A size of 0 sectors is a device without media: an ejected pendrive, an
            // empty card-reader slot. Its sdX node stays in diskstats but it has no
            // capacity or I/O to show. Unreadable size keeps the device (no guess).
            const candidates = Array.from(stats.values()).filter(stat => CinnaMetrics.displayableDiskDevice(stat.name));
            const sizes = await CinnaMetrics.mapLimit(candidates, 6, stat => this.reader.readText(`/sys/class/block/${stat.name}/size`));
            const rawDevices = candidates.filter((_stat, index) => sizes[index]?.trim() !== "0");
            const incarnationPairs = await CinnaMetrics.mapLimit(rawDevices, 6, async (stat) => [stat.name, await this.blockIncarnation(stat.name)]);
            const currentIncarnations = new Map(incarnationPairs);
            let incarnationChanged = false;
            for (const [name, current] of currentIncarnations) {
                const previous = this.incarnations.get(name);
                if (previous !== current.token) {
                    incarnationChanged = true;
                    this.topology.delete(name);
                }
            }
            for (const name of this.incarnations.keys())
                if (!currentIncarnations.has(name))
                    incarnationChanged = true;
            if (incarnationChanged) {
                // /dev/disk/by-id and /sys/dev/block can both be reused immediately after
                // hotplug; bypass their TTL whenever the active device set/incarnation changes.
                this.blockAliasesAt = -Infinity;
                this.mountDevices.clear();
            }
            const aliases = await this.discoverBlockAliases(now, incarnationChanged);
            // A later mount on the same path hides the earlier one, and statvfs only
            // ever answers for the one on top: keep the last entry of each path.
            const everyMount = CinnaMetrics.parseMountInfo(mountText);
            const topmost = new Map(everyMount.map((item, index) => [item.mountPoint, index]));
            const allMounts = everyMount.filter((item, index) => topmost.get(item.mountPoint) === index);
            const mount = allMounts.find(item => item.mountPoint === "/") ?? null;
            const rootMount = mount ? { major: mount.major, minor: mount.minor, source: mount.source, fsType: mount.fsType } : null;
            const source = rootMount?.source ?? null;
            const shouldResolveSource = source !== null && /^(?:\/dev\/(?:mapper|disk)\/|\/dev\/root$)/.test(source);
            const [resolvedSource, rootSysfs] = await Promise.all([
                shouldResolveSource ? this.reader.readLink(source) : Promise.resolve(null),
                rootMount ? this.resolveMountDevice(rootMount.major, rootMount.minor, now, true) : Promise.resolve(null)
            ]);
            const elapsed = this.previousTime === null ? 0 : countedAt - this.previousTime;
            const nextPrevious = new Map();
            const devices = await CinnaMetrics.mapLimit(rawDevices, 6, async (stat) => {
                const incarnation = currentIncarnations.get(stat.name);
                const baselineKey = `${stat.major}:${stat.minor}|${incarnation.token}`;
                const rate = CinnaMetrics.calculateDiskRate(this.previous.get(baselineKey) ?? null, stat, elapsed);
                nextPrevious.set(baselineKey, stat);
                const topology = await this.blockTopology(stat.name, now, aliases.get(stat.name) ?? null, incarnation);
                return { major: stat.major, minor: stat.minor, name: stat.name, stableId: topology.stableId,
                    readBytesPerSecond: rate.readBytesPerSecond, writeBytesPerSecond: rate.writeBytesPerSecond,
                    readsPerSecond: rate.readsPerSecond, writesPerSecond: rate.writesPerSecond,
                    utilizationPercent: rate.utilizationPercent, readLatencyMs: rate.readLatencyMs, writeLatencyMs: rate.writeLatencyMs,
                    readBytesTotal: stat.sectorsRead * 512, writeBytesTotal: stat.sectorsWritten * 512,
                    parentName: topology.parentName, displayName: topology.displayName,
                    utilizationSource: rate.utilizationPercent === null ? null : { source: `/proc/diskstats:${stat.name}`, quality: "direct" } };
            });
            // Some kernels expose throughput for a partition but only whole-disk busy time.
            // Borrow only utilization from the parent and mark it as derived; bytes/IOPS stay device-local.
            for (let i = 0; i < devices.length; i++) {
                const device = devices[i];
                if (device.utilizationPercent !== null)
                    continue;
                const parent = device.parentName ?? CinnaMetrics.parentBlockDeviceName(device.name);
                if (!parent)
                    continue;
                const parentDevice = devices.find(candidate => candidate.name === parent);
                if (parentDevice?.utilizationPercent !== null && parentDevice?.utilizationPercent !== undefined)
                    devices[i] = { ...device, utilizationPercent: parentDevice.utilizationPercent,
                        utilizationSource: { source: `/proc/diskstats:${parent}`, quality: "derived" } };
            }
            devices.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
            const rootStat = CinnaMetrics.resolveRootDiskStat(stats, rootMount, resolvedSource, rootSysfs?.sysfsPath ?? null);
            const rootDevice = rootStat ? devices.find(device => device.major === rootStat.major && device.minor === rootStat.minor) ?? null : null;
            let activityDevice = rootDevice;
            if (rootDevice && rootDevice.utilizationPercent === null) {
                const parent = rootDevice.parentName ?? CinnaMetrics.parentBlockDeviceName(rootDevice.name);
                if (parent)
                    activityDevice = devices.find(device => device.name === parent) ?? rootDevice;
            }
            const total = filesystem?.totalBytes ?? null, free = filesystem?.freeBytes ?? null;
            const { used, percent } = filesystemUsage(filesystem);
            const root = (filesystem || rootMount || rootDevice) ? {
                path: "/", source: rootMount?.source ?? null, fsType: rootMount?.fsType ?? null, readOnly: mount?.readOnly === true,
                deviceName: rootDevice?.name ?? rootSysfs?.name ?? CinnaMetrics.blockDeviceNameFromPath(resolvedSource) ?? CinnaMetrics.blockDeviceNameFromPath(rootMount?.source ?? null),
                totalBytes: total, freeBytes: free, usedBytes: used, usedPercent: percent,
                readBytesPerSecond: rootDevice?.readBytesPerSecond ?? null, writeBytesPerSecond: rootDevice?.writeBytesPerSecond ?? null,
                readsPerSecond: rootDevice?.readsPerSecond ?? null, writesPerSecond: rootDevice?.writesPerSecond ?? null,
                utilizationPercent: activityDevice?.utilizationPercent ?? null,
                utilizationSource: activityDevice?.utilizationSource ?? null,
                readLatencyMs: rootDevice?.readLatencyMs ?? null, writeLatencyMs: rootDevice?.writeLatencyMs ?? null,
                parentName: rootDevice?.parentName ?? null, displayName: rootDevice?.displayName ?? null
            } : null;
            const visibleMounts = allMounts.filter(CinnaMetrics.displayableMount)
                .sort((a, b) => a.mountPoint === "/" ? -1 : b.mountPoint === "/" ? 1 : a.mountPoint.localeCompare(b.mountPoint))
                .slice(0, 64);
            const mounts = await CinnaMetrics.mapLimit(visibleMounts, 4, async (info) => {
                const [fs, resolved] = await Promise.all([
                    this.filesystemInfo(info.mountPoint, now, filesystem), this.resolveMountDevice(info.major, info.minor, now)
                ]);
                const mountTotal = fs?.totalBytes ?? null, mountFree = fs?.freeBytes ?? null;
                const { used: mountUsed, percent: mountPercent } = filesystemUsage(fs);
                return { path: info.mountPoint, source: info.source, fsType: info.fsType, readOnly: info.readOnly === true,
                    deviceName: resolved.name ?? CinnaMetrics.blockDeviceNameFromPath(info.source),
                    totalBytes: mountTotal, freeBytes: mountFree, usedBytes: mountUsed, usedPercent: mountPercent };
            });
            const deduped = mounts.sort((a, b) => a.path.localeCompare(b.path));
            this.previous = nextPrevious;
            this.previousTime = countedAt;
            const activeNames = new Set(rawDevices.map(device => device.name));
            this.incarnations.clear();
            for (const [name, value] of currentIncarnations)
                this.incarnations.set(name, value.token);
            for (const name of Array.from(this.topology.keys()))
                if (!activeNames.has(name))
                    this.topology.delete(name);
            const activeMountKeys = new Set(visibleMounts.map(item => `${item.major}:${item.minor}`));
            if (rootMount)
                activeMountKeys.add(`${rootMount.major}:${rootMount.minor}`);
            for (const key of Array.from(this.mountDevices.keys()))
                if (!activeMountKeys.has(key))
                    this.mountDevices.delete(key);
            const activeMountPaths = new Set(visibleMounts.map(item => item.mountPoint));
            for (const path of Array.from(this.mountFilesystems.keys()))
                if (!activeMountPaths.has(path))
                    this.mountFilesystems.delete(path);
            if (!root && devices.length === 0 && deduped.length === 0)
                return null;
            return { root, devices, mounts: deduped };
        }
    }
    CinnaMetrics.StorageProvider = StorageProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    class HwmonProvider {
        constructor(reader, registry) {
            this.reader = reader;
            this.registry = registry;
            this.discoveredAt = -Infinity;
            this.rescanRequested = true;
            this.disposed = false;
            this.latest = new Map();
        }
        requestRescan() { this.rescanRequested = true; }
        dispose() { this.disposed = true; }
        async sample(needed = () => true) {
            const now = this.reader.monotonicSeconds();
            if (this.rescanRequested || now - this.discoveredAt >= 60) {
                this.rescanRequested = false;
                await this.discover();
                this.discoveredAt = now;
                const known = new Set(this.registry.getByProvider("hwmon").map(sensor => sensor.id));
                for (const id of Array.from(this.latest.keys()))
                    if (!known.has(id))
                        this.latest.delete(id);
            }
            if (this.disposed)
                return { sensors: [] };
            const sensors = await CinnaMetrics.mapLimit(this.registry.getByProvider("hwmon"), 4, async (sensor) => {
                const last = this.latest.get(sensor.id);
                if (last && now - last.at < CinnaMetrics.BACKGROUND_REFRESH_SECONDS && !needed(sensor))
                    return { ...last.reading, sensor, reused: true };
                const reading = await this.readSensor(sensor);
                this.latest.set(sensor.id, { reading, at: now });
                return reading;
            });
            return { sensors };
        }
        async readSensor(sensor) {
            const result = (status, value = null, alarm = false) => ({ sensor, status, value, alarm });
            if (this.disposed)
                return result("unavailable");
            if (sensor.runtimeStatusPath && (await this.reader.readText(sensor.runtimeStatusPath))?.trim() === "suspended")
                return result("suspended");
            if (sensor.enablePath) {
                const enabled = CinnaMetrics.integer(await this.reader.readText(sensor.enablePath));
                if (enabled === 0)
                    return result("disabled");
                if (enabled !== 1)
                    return result("unavailable");
            }
            if (sensor.faultPath) {
                const fault = CinnaMetrics.integer(await this.reader.readText(sensor.faultPath));
                if (fault === 1)
                    return result("fault");
                if (fault !== 0)
                    return result("unavailable");
            }
            const text = await this.reader.readText(sensor.sourcePath);
            if (text === null)
                return result("unavailable");
            const value = CinnaMetrics.parseHwmonValue(sensor.kind, text);
            if (value === null)
                return result("invalid");
            const alarms = await CinnaMetrics.mapLimit(sensor.alarmPaths, 2, path => this.reader.readText(path));
            const alarm = alarms.some(flag => CinnaMetrics.integer(flag) === 1);
            return result("ok", value, alarm);
        }
        /**
         * The hwmon ABI permits attributes in the class device directory and in the
         * underlying physical device directory. Merge both views, preferring the class
         * path when a driver exports the same attribute in both places.
         */
        async fileIndex(directory) {
            const physical = `${directory}/device`;
            const [classNames, deviceNames] = await Promise.all([
                this.reader.listFileNames(directory), this.reader.listFileNames(physical)
            ]);
            const paths = new Map();
            for (const name of deviceNames)
                paths.set(name, `${physical}/${name}`);
            for (const name of classNames)
                paths.set(name, `${directory}/${name}`);
            return { paths, names: Array.from(paths.keys()).sort() };
        }
        defaultLabel(parsed) {
            // Keep ABI-like labels so I18n can localize them without baking a locale into the provider.
            return `${parsed.prefix}${parsed.index}`;
        }
        async discover() {
            const root = "/sys/class/hwmon";
            const names = (await this.reader.listFileNames(root)).filter(name => /^hwmon\d+$/.test(name));
            const groups = await CinnaMetrics.mapLimit(names, 2, async (name) => {
                const directory = `${root}/${name}`;
                const [rawChip, files, classLink, deviceLink] = await Promise.all([
                    this.reader.readText(`${directory}/name`), this.fileIndex(directory),
                    this.reader.readLink(directory), this.reader.readLink(`${directory}/device`)
                ]);
                const chip = CinnaMetrics.safeText(rawChip ?? name, name);
                const devicePath = CinnaMetrics.stableHwmonDevicePath(deviceLink ?? classLink ?? directory);
                const groupId = CinnaMetrics.hwmonSensorId(chip, devicePath, "group");
                const candidates = new Map();
                for (const file of files.names) {
                    const parsed = CinnaMetrics.sensorMeasurementFromName(file);
                    if (!parsed)
                        continue;
                    const stem = `${parsed.prefix}${parsed.index}`;
                    const current = candidates.get(stem) ?? [];
                    current.push(parsed);
                    candidates.set(stem, current);
                }
                const runtimeStatus = `${directory}/device/power/runtime_status`;
                const runtimeStatusPath = /^(?:amdgpu|radeon|nouveau|nvidia|i915|xe)$/.test(chip)
                    && (await this.reader.readText(runtimeStatus)) !== null ? runtimeStatus : undefined;
                const definitions = [];
                for (const [stem, measurements] of candidates) {
                    if (this.disposed)
                        continue;
                    // Prefer the instantaneous/direct ABI input. If a driver exposes only a
                    // hardware-averaged voltage/current/power channel, use that rather than
                    // dropping the sensor entirely.
                    const selected = measurements.find(item => item.item === "input") ?? measurements.find(item => item.item === "average");
                    if (!selected)
                        continue;
                    const sourceName = `${stem}_${selected.item}`;
                    const sourcePath = files.paths.get(sourceName);
                    if (!sourcePath)
                        continue;
                    const locate = (suffix) => files.paths.get(`${stem}_${suffix}`);
                    const labelPath = locate("label"), maxPath = locate("max"), criticalPath = locate("crit");
                    const [labelText, maxText, criticalText] = await Promise.all([
                        labelPath ? this.reader.readText(labelPath) : Promise.resolve(null),
                        maxPath ? this.reader.readText(maxPath) : Promise.resolve(null),
                        criticalPath ? this.reader.readText(criticalPath) : Promise.resolve(null)
                    ]);
                    const critical = CinnaMetrics.hwmonLimit(selected.kind, criticalText);
                    if (chip === "fam15h_power") {
                        const current = CinnaMetrics.parseHwmonValue(selected.kind, (await this.reader.readText(sourcePath)) ?? "");
                        if (CinnaMetrics.brokenPackagePower(chip, selected.kind, current, critical))
                            continue;
                    }
                    const label = CinnaMetrics.safeText(labelText ?? "", this.defaultLabel(selected));
                    definitions.push({
                        id: CinnaMetrics.hwmonSensorId(chip, devicePath, stem), providerId: "hwmon", groupId, group: chip, devicePath,
                        label, kind: selected.kind, unit: CinnaMetrics.sensorUnitForKind(selected.kind), sourcePath, runtimeStatusPath,
                        faultPath: locate("fault") ?? locate("input_fault"),
                        // amdgpu's fanN_enable is the control mode: 0 means automatic, not "sensor off".
                        enablePath: chip === "amdgpu" && selected.kind === "fan" ? undefined : locate("enable"),
                        alarmPaths: ["alarm", "min_alarm", "max_alarm", "lcrit_alarm", "crit_alarm", "emergency_alarm", "cap_alarm"]
                            .map(locate).filter((path) => path !== undefined),
                        sourceQuality: "direct", sourceItem: selected.item,
                        max: CinnaMetrics.hwmonLimit(selected.kind, maxText),
                        critical
                    });
                }
                return definitions;
            });
            if (this.disposed)
                return;
            const definitions = [].concat(...groups).sort((a, b) => a.groupId.localeCompare(b.groupId)
                || a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label, undefined, { numeric: true }));
            this.registry.replaceProviderSensors("hwmon", definitions);
        }
    }
    CinnaMetrics.HwmonProvider = HwmonProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    const num = (text) => CinnaMetrics.finiteTelemetryNumber(text ?? null);
    function parseDpmClock(text) {
        if (!text)
            return null;
        const line = text.split(/\n/).find(item => /\*/.test(item)) ?? text.split(/\n/)[0];
        if (!line)
            return null;
        const match = /([0-9]+(?:\.[0-9]+)?)\s*(MHz|GHz)/i.exec(line);
        if (!match)
            return null;
        const value = Number(match[1]);
        return Number.isFinite(value) ? value * (/GHz/i.test(match[2]) ? 1000 : 1) : null;
    }
    function vendorLabel(vendor) {
        const clean = vendor.trim().toLowerCase();
        return clean === "0x1002" ? "AMD" : clean === "0x8086" ? "Intel" : clean === "0x10de" ? "NVIDIA" : clean || "GPU";
    }
    /**
     * Product name from udev's ID_MODEL_FROM_DATABASE ("GT218 [GeForce 210]").
     * The brackets hold the commercial name and the text before them the chip. A
     * trailing "(...)" is the board's subsystem: more specific when it names a GPU
     * ("Radeon R7 Graphics"), but often just the computer model ("ThinkPad T480").
     */
    function gpuModelName(database, vendor) {
        const text = CinnaMetrics.safeText(database ?? "", "").trim();
        if (!text)
            return null;
        const subsystem = /\s\(([^()]+)\)$/.exec(text);
        const main = subsystem ? text.slice(0, subsystem.index).trim() : text;
        const branded = /radeon|geforce|quadro|\b[rg]tx\b|titan|tesla|firepro|\biris\b|\barc\b|\bu?hd graphics/i;
        const bracket = /\[([^\[\]]+)\]$/.exec(main);
        const model = (subsystem && branded.test(subsystem[1]) ? subsystem[1] : bracket ? bracket[1] : main).trim();
        if (!model)
            return null;
        const known = /^(?:AMD|Intel|NVIDIA)$/.test(vendor);
        return known && !model.toLowerCase().startsWith(vendor.toLowerCase()) ? `${vendor} ${model}` : model;
    }
    CinnaMetrics.gpuModelName = gpuModelName;
    function gpuId(label, pci, driver, card) {
        if (pci)
            return `${label.toLowerCase()}:${pci}`;
        return CinnaMetrics.stableHardwareId("gpu", label, null, driver, card).replace(/^gpu:/, "");
    }
    /** PCI runtime PM state. Reading power/runtime_status never resumes the device. */
    function parseRuntimeStatus(text) {
        const value = (text ?? "").trim().toLowerCase();
        if (value === "suspended" || value === "suspending")
            return "suspended";
        if (value === "active" || value === "resuming")
            return "active";
        return null;
    }
    CinnaMetrics.parseRuntimeStatus = parseRuntimeStatus;
    function plausiblePercent(value) {
        return value !== null && value >= 0 && value <= 100 ? value : null;
    }
    function plausibleBytes(value) {
        return value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;
    }
    function parseNvidiaSmi(text) {
        if (!text)
            return [];
        const result = [];
        for (const line of text.split(/\n/)) {
            if (!line.trim())
                continue;
            const f = line.split(",").map(value => value.trim());
            if (f.length < 10)
                continue;
            const value = (index) => /^(?:N\/A|\[Not Supported\]|)$/i.test(f[index] ?? "") ? null : num(f[index]);
            const usedMiB = value(3), totalMiB = value(4);
            result.push({ pci: CinnaMetrics.normalizePciAddress(f[0]) ?? f[0].toLowerCase(), name: CinnaMetrics.safeText(f[1], "NVIDIA GPU"), usage: value(2),
                memoryUsed: usedMiB === null ? null : usedMiB * 1024 ** 2, memoryTotal: totalMiB === null ? null : totalMiB * 1024 ** 2,
                temperature: value(5), power: value(6), coreClock: value(7), memoryClock: value(8), fanPercent: value(9) });
        }
        return result;
    }
    CinnaMetrics.parseNvidiaSmi = parseNvidiaSmi;
    class GpuProvider {
        constructor(reader) {
            this.reader = reader;
            this.intelIdle = new Map();
            this.capabilityCache = new Map();
            this.intelPathCache = new Map();
            /** Last awake reading per GPU id: keeps names and memory/fan kinds stable while asleep. */
            this.lastAwake = new Map();
            this.basics = [];
            this.basicsAt = -Infinity;
            this.nvidiaCache = [];
            this.nvidiaAt = -Infinity;
        }
        requestRescan() {
            this.basicsAt = -Infinity;
            this.intelIdle.clear();
            this.intelPathCache.clear();
            this.capabilityCache.clear();
            this.nvidiaAt = -Infinity;
        }
        async discoverBasics(now) {
            if (now - this.basicsAt < 30)
                return this.basics;
            const root = "/sys/class/drm";
            const cards = (await this.reader.listFileNames(root)).filter(name => /^card\d+$/.test(name))
                .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
            this.basics = await CinnaMetrics.mapLimit(cards, 2, async (card) => {
                const base = `${root}/${card}/device`;
                const [vendorText, uevent, driverLink, deviceLink] = await Promise.all([
                    this.reader.readText(`${base}/vendor`), this.reader.readText(`${base}/uevent`),
                    this.reader.readLink(`${base}/driver`), this.reader.readLink(base)
                ]);
                const values = CinnaMetrics.parseKeyValueLines(uevent);
                const vendor = (vendorText ?? "").trim().toLowerCase();
                const driver = values.get("DRIVER") ?? CinnaMetrics.pathBasename(driverLink);
                const pci = CinnaMetrics.normalizePciAddress(values.get("PCI_SLOT_NAME") ?? null) ?? CinnaMetrics.normalizePciAddress(deviceLink);
                // udev already resolved the PCI ids against hwdb: one tiny world-readable
                // file per card, and no device access (a sleeping GPU stays asleep).
                const udev = pci ? CinnaMetrics.parseKeyValueLines(await this.reader.readText(`/run/udev/data/+pci:${pci}`)) : null;
                const model = gpuModelName(udev?.get("E:ID_MODEL_FROM_DATABASE"), vendorLabel(vendor));
                return { card, base, vendor, driver, pci, model };
            });
            // Two identical cards still need telling apart.
            this.basics = this.basics.map(item => item.model !== null
                && this.basics.filter(other => other.model === item.model).length > 1 ? { ...item, model: `${item.model} (${item.card})` } : item);
            this.basicsAt = now;
            return this.basics;
        }
        intelActivity(key, idleMs, now) {
            if (!Number.isFinite(idleMs) || idleMs < 0)
                return null;
            const previous = this.intelIdle.get(key);
            this.intelIdle.set(key, { idleMs, timeSeconds: now });
            if (!previous || now <= previous.timeSeconds || idleMs < previous.idleMs)
                return null;
            const elapsedMs = (now - previous.timeSeconds) * 1000;
            if (elapsedMs <= 0)
                return null;
            const idleDelta = idleMs - previous.idleMs;
            const active = 100 * (1 - idleDelta / elapsedMs);
            return Math.max(0, Math.min(100, active));
        }
        async intelTelemetryPaths(cardBase, base) {
            const now = this.reader.monotonicSeconds();
            const key = `${cardBase}|${base}`;
            const cached = this.intelPathCache.get(key);
            if (cached && now - cached.checkedAt < 60)
                return cached.paths;
            const actual = [], requested = [], idle = [];
            const addI915Gt = (gt) => {
                actual.push(`${cardBase}/gt/${gt}/rps_act_freq_mhz`);
                requested.push(`${cardBase}/gt/${gt}/rps_cur_freq_mhz`);
                idle.push(`${cardBase}/gt/${gt}/rc6_residency_ms`);
            };
            const gtNames = (await this.reader.listFileNames(`${cardBase}/gt`)).filter(name => /^gt\d+$/.test(name));
            for (const gt of gtNames)
                addI915Gt(gt);
            // Keep gt0 as a compatibility probe even when directory enumeration is unavailable/restricted.
            if (!gtNames.includes("gt0"))
                addI915Gt("gt0");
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
            const paths = { actual: CinnaMetrics.uniqueStrings(actual), requested: CinnaMetrics.uniqueStrings(requested), idle: CinnaMetrics.uniqueStrings(idle) };
            this.intelPathCache.set(key, { paths, checkedAt: now });
            return paths;
        }
        async intelSummary(card, cardBase, base) {
            const paths = await this.intelTelemetryPaths(cardBase, base);
            const [actualValues, requestedValues, idleValues] = await Promise.all([
                CinnaMetrics.readTelemetryNumbers(this.reader, paths.actual.map(path => ({ path, min: 0, max: 100000, quality: "direct", source: path }))),
                CinnaMetrics.readTelemetryNumbers(this.reader, paths.requested.map(path => ({ path, min: 0, max: 100000, quality: "direct", source: path }))),
                CinnaMetrics.readTelemetryNumbers(this.reader, paths.idle.map(path => ({ path, min: 0, max: Number.MAX_SAFE_INTEGER, quality: "derived", source: path })))
            ]);
            const preferSpecific = (values) => {
                const specific = values.filter(value => /\/(?:gt\/gt\d+|tile\d+\/gt\d+)\//.test(value.provenance.source));
                return specific.length ? specific : values;
            };
            const chooseClock = (values) => {
                const selected = preferSpecific(values);
                if (!selected.length)
                    return null;
                // A device can expose several GT/tile clocks. A single summary metric uses the
                // highest active/requested value rather than pretending one GT represents all.
                return selected.reduce((best, item) => item.value > best.value ? item : best);
            };
            const idleSelected = preferSpecific(idleValues);
            const activities = idleSelected.map(item => ({ value: this.intelActivity(`${card}:${item.provenance.source}`, item.value, item.time), source: item.provenance }))
                .filter((item) => item.value !== null);
            const activity = activities.length ? activities.reduce((sum, item) => sum + item.value, 0) / activities.length : null;
            return { actual: chooseClock(actualValues), requested: chooseClock(requestedValues), activity,
                activitySource: activities.length ? { source: activities.map(item => item.source.source).join(" + "), quality: "derived" } : null };
        }
        async hwmonValues(base) {
            const hwmons = await this.reader.listFileNames(`${base}/hwmon`);
            const telemetry = {};
            const temperatures = [];
            let power = null, fan = null, fanPercent = null;
            for (const name of hwmons) {
                const hw = `${base}/hwmon/${name}`;
                const listed = await this.reader.listFileNames(hw);
                // Some sysfs views/drivers permit reading known attributes even when directory
                // enumeration is restricted. Probe a small ABI-standard fallback set as well.
                const files = CinnaMetrics.uniqueStrings([...listed, "temp1_input", "temp2_input", "power1_average", "power1_input", "fan1_input", "pwm1"]);
                const inputs = files.map(file => ({ file, parsed: CinnaMetrics.sensorMeasurementFromName(file) }))
                    .filter((entry) => entry.parsed !== null)
                    .sort((a, b) => {
                    if (a.parsed.kind !== "power" || b.parsed.kind !== "power")
                        return 0;
                    return (a.parsed.item === "input" ? 0 : 1) - (b.parsed.item === "input" ? 0 : 1);
                });
                for (const entry of inputs) {
                    const parsed = entry.parsed;
                    if (parsed.item !== "input" && parsed.kind !== "power")
                        continue;
                    const stem = `${parsed.prefix}${parsed.index}`;
                    const raw = await this.reader.readText(`${hw}/${entry.file}`);
                    const value = raw === null ? null : CinnaMetrics.parseHwmonValue(parsed.kind, raw);
                    if (value === null)
                        continue;
                    if (parsed.kind === "temperature") {
                        const label = CinnaMetrics.safeText((await this.reader.readText(`${hw}/${stem}_label`)) ?? "", stem).toLowerCase();
                        const score = /(?:edge|gpu|package)/.test(label) ? 100 : /(?:junction|hotspot)/.test(label) ? 80 : /(?:mem|memory)/.test(label) ? 30 : 50;
                        temperatures.push({ value, score, source: `${hw}/${entry.file}` });
                    }
                    else if (parsed.kind === "power" && power === null) {
                        power = value;
                        telemetry.power = { source: `${hw}/${entry.file}`, quality: "direct" };
                    }
                    else if (parsed.kind === "fan" && fan === null) {
                        fan = value;
                        telemetry.fan = { source: `${hw}/${entry.file}`, quality: "direct" };
                    }
                }
                if (fanPercent === null) {
                    const pwmNames = files.filter(file => /^pwm\d+$/.test(file)).sort();
                    for (const pwm of pwmNames) {
                        const raw = CinnaMetrics.integer(await this.reader.readText(`${hw}/${pwm}`));
                        if (raw !== null && raw >= 0 && raw <= 255) {
                            fanPercent = raw / 255 * 100;
                            telemetry["fan.percent"] = { source: `${hw}/${pwm}`, quality: "direct" };
                            break;
                        }
                    }
                }
            }
            temperatures.sort((a, b) => b.score - a.score);
            const temperature = temperatures[0]?.value ?? null;
            if (temperatures[0])
                telemetry.temperature = { source: temperatures[0].source, quality: "direct" };
            return { temperature, power, fan, fanPercent, telemetry };
        }
        /** Driver-reported name, then the last known one, then udev's, then "Vendor cardN". */
        deviceName(id, driverName, basic) {
            const generic = `${vendorLabel(basic.vendor)} ${basic.card}`, last = this.lastAwake.get(id)?.name;
            return driverName ?? (last && last !== generic ? last : null) ?? basic.model ?? generic;
        }
        /** A sleeping GPU keeps its identity and previously discovered capabilities
         * (so rows do not disappear) but none of its telemetry files are touched. */
        suspendedDevice(basic) {
            const { card, vendor, driver, pci } = basic;
            const label = vendorLabel(vendor);
            const id = gpuId(label, pci, driver, card);
            // Residency counters do not describe the suspended interval; restart the delta.
            for (const key of Array.from(this.intelIdle.keys()))
                if (key.startsWith(`${card}:`))
                    this.intelIdle.delete(key);
            const last = this.lastAwake.get(id);
            // A manual rescan clears capabilities; do not drop rows just because the GPU sleeps.
            const caps = this.capabilityCache.get(id) ?? new Set(last?.capabilities ?? []);
            this.capabilityCache.set(id, caps);
            const nvName = this.nvidiaCache.find(item => CinnaMetrics.normalizePciAddress(item.pci) === pci)?.name;
            return { id, card, vendor: label, driver, pciAddress: pci, name: this.deviceName(id, nvName, basic),
                usagePercent: null, memoryUsedBytes: null, memoryTotalBytes: null, memoryUsagePercent: null, memoryKind: last?.memoryKind ?? null,
                sharedMemoryUsedBytes: null, sharedMemoryTotalBytes: null, coreClockMHz: null, requestedCoreClockMHz: null, memoryClockMHz: null,
                temperatureCelsius: null, powerWatts: null, fanRpm: null, fanPercent: null, fanPercentKind: last?.fanPercentKind ?? null,
                capabilities: Array.from(caps).sort(), telemetry: last?.telemetry ?? {}, runtimeStatus: "suspended" };
        }
        async sample() {
            const root = "/sys/class/drm";
            const now = this.reader.monotonicSeconds();
            const basics = await this.discoverBasics(now);
            // Probing a runtime-suspended discrete GPU (amdgpu sysfs, hwmon, nvidia-smi)
            // wakes it and keeps it powered, which drains hybrid-graphics laptops.
            const runtime = new Map();
            await Promise.all(basics.map(async (item) => runtime.set(item.card, parseRuntimeStatus(await this.reader.readText(`${item.base}/power/runtime_status`)))));
            const hasNvidia = basics.some(item => (item.vendor === "0x10de" || item.driver === "nvidia") && runtime.get(item.card) !== "suspended");
            let nvidia = [];
            if (hasNvidia && this.reader.runCommand) {
                if (now - this.nvidiaAt < 4)
                    nvidia = this.nvidiaCache;
                else {
                    nvidia = parseNvidiaSmi(await this.reader.runCommand([
                        "nvidia-smi", "--query-gpu=pci.bus_id,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,clocks.gr,clocks.mem,fan.speed",
                        "--format=csv,noheader,nounits"
                    ]));
                    this.nvidiaCache = nvidia;
                    this.nvidiaAt = now;
                }
            }
            const devices = await CinnaMetrics.mapLimit(basics, 2, async (basic) => {
                const { card, base, vendor, driver, pci } = basic;
                const cardBase = `${root}/${card}`;
                const runtimeStatus = runtime.get(card) ?? null;
                if (runtimeStatus === "suspended")
                    return this.suspendedDevice(basic);
                const isIntel = vendor === "0x8086" || driver === "i915" || driver === "xe";
                const isAmd = vendor === "0x1002" || driver === "amdgpu";
                const isNvidia = vendor === "0x10de" || driver === "nvidia";
                const readIf = (condition, path) => condition ? this.reader.readText(path) : Promise.resolve(null);
                const [busyText, memBusyText, vramUsedText, vramTotalText, gttUsedText, gttTotalText, sclk, mclk, hw, intel] = await Promise.all([
                    readIf(!isIntel && !isNvidia, `${base}/gpu_busy_percent`), readIf(isAmd, `${base}/mem_busy_percent`),
                    readIf(isAmd, `${base}/mem_info_vram_used`), readIf(isAmd, `${base}/mem_info_vram_total`),
                    readIf(isAmd, `${base}/mem_info_gtt_used`), readIf(isAmd, `${base}/mem_info_gtt_total`),
                    readIf(isAmd, `${base}/pp_dpm_sclk`), readIf(isAmd, `${base}/pp_dpm_mclk`),
                    this.hwmonValues(base), isIntel ? this.intelSummary(card, cardBase, base) : Promise.resolve(null)
                ]);
                const nv = nvidia.find(item => CinnaMetrics.normalizePciAddress(item.pci) === pci) ?? null;
                const telemetry = { ...hw.telemetry };
                let usagePercent = null;
                if (nv?.usage !== null && nv?.usage !== undefined) {
                    usagePercent = plausiblePercent(nv.usage);
                    telemetry.usage = { source: "nvidia-smi", quality: "direct" };
                }
                else {
                    const busy = plausiblePercent(num(busyText));
                    if (busy !== null) {
                        usagePercent = busy;
                        telemetry.usage = { source: `${base}/gpu_busy_percent`, quality: "direct" };
                    }
                    else if (intel?.activity !== null && intel?.activity !== undefined) {
                        usagePercent = intel.activity;
                        if (intel.activitySource)
                            telemetry.usage = intel.activitySource;
                    }
                }
                const vramUsed = plausibleBytes(num(vramUsedText)), vramTotal = plausibleBytes(num(vramTotalText));
                const gttUsed = plausibleBytes(num(gttUsedText)), gttTotal = plausibleBytes(num(gttTotalText));
                let memoryUsedBytes = nv?.memoryUsed ?? vramUsed;
                let memoryTotalBytes = nv?.memoryTotal ?? vramTotal;
                let memoryKind = memoryTotalBytes !== null && memoryTotalBytes > 0 ? "vram" : null;
                if (nv) {
                    memoryKind = "vram";
                    telemetry.memory = { source: "nvidia-smi", quality: "direct" };
                }
                else if (vramTotal !== null && vramTotal > 0)
                    telemetry.memory = { source: `${base}/mem_info_vram_*`, quality: "direct" };
                else if (gttTotal !== null && gttTotal > 0) {
                    memoryUsedBytes = gttUsed;
                    memoryTotalBytes = gttTotal;
                    memoryKind = "gtt";
                    telemetry.memory = { source: `${base}/mem_info_gtt_*`, quality: "direct" };
                }
                const memoryUsagePercent = plausiblePercent(num(memBusyText));
                if (memoryUsagePercent !== null)
                    telemetry["memory.usage"] = { source: `${base}/mem_busy_percent`, quality: "direct" };
                const amdCoreClock = parseDpmClock(sclk), amdMemoryClock = parseDpmClock(mclk);
                let coreClockMHz = nv?.coreClock ?? amdCoreClock ?? intel?.actual?.value ?? null;
                let requestedCoreClockMHz = intel?.requested?.value ?? null;
                const memoryClockMHz = nv?.memoryClock ?? amdMemoryClock;
                if (nv?.coreClock !== null && nv?.coreClock !== undefined)
                    telemetry["clock.core"] = { source: "nvidia-smi", quality: "direct" };
                else if (amdCoreClock !== null)
                    telemetry["clock.core"] = { source: `${base}/pp_dpm_sclk`, quality: "direct" };
                else if (intel?.actual)
                    telemetry["clock.core"] = intel.actual.provenance;
                if (intel?.requested)
                    telemetry["clock.requested"] = intel.requested.provenance;
                if (nv?.memoryClock !== null && nv?.memoryClock !== undefined)
                    telemetry["clock.memory"] = { source: "nvidia-smi", quality: "direct" };
                else if (amdMemoryClock !== null)
                    telemetry["clock.memory"] = { source: `${base}/pp_dpm_mclk`, quality: "direct" };
                let temperature = nv?.temperature ?? hw.temperature;
                let power = nv?.power ?? hw.power;
                let fanPercent = nv?.fanPercent ?? hw.fanPercent;
                if (nv?.temperature !== null && nv?.temperature !== undefined)
                    telemetry.temperature = { source: "nvidia-smi", quality: "direct" };
                if (nv?.power !== null && nv?.power !== undefined)
                    telemetry.power = { source: "nvidia-smi", quality: "direct" };
                if (nv?.fanPercent !== null && nv?.fanPercent !== undefined)
                    telemetry["fan.percent"] = { source: "nvidia-smi", quality: "direct" };
                // Sanity gates prevent broken firmware/sentinels from surfacing as valid data.
                if (coreClockMHz !== null && (!Number.isFinite(coreClockMHz) || coreClockMHz < 0 || coreClockMHz > 100000))
                    coreClockMHz = null;
                if (requestedCoreClockMHz !== null && (!Number.isFinite(requestedCoreClockMHz) || requestedCoreClockMHz < 0 || requestedCoreClockMHz > 100000))
                    requestedCoreClockMHz = null;
                if (temperature !== null && (!Number.isFinite(temperature) || temperature < -273.15 || temperature > 1000))
                    temperature = null;
                if (power !== null && (!Number.isFinite(power) || power < 0 || power > 100000))
                    power = null;
                fanPercent = plausiblePercent(fanPercent);
                const label = vendorLabel(vendor);
                const id = gpuId(label, pci, driver, card);
                const caps = this.capabilityCache.get(id) ?? new Set();
                if (usagePercent !== null || telemetry.usage)
                    caps.add("usage");
                if (memoryUsedBytes !== null)
                    caps.add("memory.used");
                if (memoryTotalBytes !== null)
                    caps.add("memory.total");
                if (memoryUsagePercent !== null)
                    caps.add("memory.usage");
                const exposeShared = isAmd && memoryKind === "vram";
                if (exposeShared && gttUsed !== null)
                    caps.add("memory.shared.used");
                if (exposeShared && gttTotal !== null)
                    caps.add("memory.shared.total");
                if (coreClockMHz !== null || telemetry["clock.core"])
                    caps.add("clock.core");
                if (requestedCoreClockMHz !== null || telemetry["clock.requested"])
                    caps.add("clock.requested");
                if (memoryClockMHz !== null || telemetry["clock.memory"])
                    caps.add("clock.memory");
                if (temperature !== null || telemetry.temperature)
                    caps.add("temperature");
                if (power !== null || telemetry.power)
                    caps.add("power");
                if (hw.fan !== null || telemetry.fan)
                    caps.add("fan.rpm");
                if (fanPercent !== null || telemetry["fan.percent"])
                    caps.add("fan.percent");
                this.capabilityCache.set(id, caps);
                const fanPercentKind = nv?.fanPercent !== null && nv?.fanPercent !== undefined ? "speed"
                    : hw.fanPercent !== null ? "pwm" : null;
                const device = { id, card, vendor: label, driver, pciAddress: pci,
                    name: this.deviceName(id, nv?.name, basic), usagePercent, memoryUsedBytes, memoryTotalBytes,
                    memoryUsagePercent, memoryKind, sharedMemoryUsedBytes: exposeShared ? gttUsed : null, sharedMemoryTotalBytes: exposeShared ? gttTotal : null,
                    coreClockMHz, requestedCoreClockMHz, memoryClockMHz,
                    temperatureCelsius: temperature, powerWatts: power, fanRpm: hw.fan, fanPercent, fanPercentKind,
                    capabilities: Array.from(caps).sort(), telemetry, runtimeStatus };
                this.lastAwake.set(id, device);
                return device;
            });
            const activeIds = new Set(devices.map(device => device.id));
            for (const id of Array.from(this.capabilityCache.keys()))
                if (!activeIds.has(id))
                    this.capabilityCache.delete(id);
            for (const id of Array.from(this.lastAwake.keys()))
                if (!activeIds.has(id))
                    this.lastAwake.delete(id);
            const activeCards = new Set(basics.map(item => item.card));
            for (const key of Array.from(this.intelIdle.keys())) {
                const colon = key.indexOf(":");
                const card = colon >= 0 ? key.slice(0, colon) : key;
                if (!activeCards.has(card))
                    this.intelIdle.delete(key);
            }
            const activeIntelKeys = new Set(basics.map(item => `${root}/${item.card}|${item.base}`));
            for (const key of Array.from(this.intelPathCache.keys()))
                if (!activeIntelKeys.has(key))
                    this.intelPathCache.delete(key);
            return devices.length ? { devices } : null;
        }
    }
    CinnaMetrics.GpuProvider = GpuProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    function batteryNumber(text) { return CinnaMetrics.finiteTelemetryNumber(text); }
    function micro(text) { const value = batteryNumber(text); return value === null ? null : value / 1000000; }
    function nonNegativeMicro(text) { const value = micro(text); return value !== null && value >= 0 ? value : null; }
    function safePercent(value) {
        return value === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(100, value));
    }
    function positiveSeconds(text) {
        const value = batteryNumber(text);
        return value !== null && value > 0 && value < 10 * 365 * 24 * 3600 ? value : null;
    }
    class BatteryProvider {
        constructor(reader) {
            this.reader = reader;
            this.metadata = new Map();
            this.capabilities = new Map();
        }
        requestRescan() { this.metadata.clear(); this.capabilities.clear(); }
        async metadataFor(name, base, now) {
            const cached = this.metadata.get(name);
            if (cached && now - cached.checkedAt < 300)
                return cached;
            // hidpp_battery_N (wireless mice and keyboards) gets a new N on every
            // reconnection; the serial number is what identifies the device.
            const numbered = /_\d+$/.test(name);
            const [manufacturerText, modelText, scopeText, serialText] = await Promise.all([
                this.reader.readText(`${base}/manufacturer`), this.reader.readText(`${base}/model_name`),
                numbered ? this.reader.readText(`${base}/scope`) : Promise.resolve(null),
                numbered ? this.reader.readText(`${base}/serial_number`) : Promise.resolve(null)
            ]);
            const serial = scopeText?.trim().toLowerCase() === "device" && serialText ? CinnaMetrics.safeText(serialText) || null : null;
            const value = { manufacturer: manufacturerText ? CinnaMetrics.safeText(manufacturerText) : null,
                model: modelText ? CinnaMetrics.safeText(modelText) : null, serial, checkedAt: now };
            this.metadata.set(name, value);
            return value;
        }
        async sample() {
            const root = "/sys/class/power_supply";
            const now = this.reader.monotonicSeconds();
            const names = await this.reader.listFileNames(root);
            const batteries = await CinnaMetrics.mapLimit(names, 3, async (name) => {
                const base = `${root}/${name}`;
                const [typeText, presentText] = await Promise.all([
                    this.reader.readText(`${base}/type`), this.reader.readText(`${base}/present`)
                ]);
                const type = CinnaMetrics.safeText(typeText ?? "");
                if (type.toLowerCase() !== "battery" || presentText?.trim() === "0") {
                    this.metadata.delete(name);
                    this.capabilities.delete(name);
                    return null;
                }
                const keys = ["status", "capacity", "capacity_level", "energy_now", "energy_full", "energy_full_design", "power_now",
                    "voltage_now", "voltage_avg", "voltage_min_design", "current_now", "current_avg", "charge_now", "charge_full", "charge_full_design",
                    "cycle_count", "time_to_empty_now", "time_to_empty_avg", "time_to_full_now", "time_to_full_avg"];
                const [values, meta] = await Promise.all([
                    Promise.all(keys.map(key => this.reader.readText(`${base}/${key}`))), this.metadataFor(name, base, now)
                ]);
                const get = (key) => values[keys.indexOf(key)];
                const voltageVolts = nonNegativeMicro(get("voltage_now")) ?? nonNegativeMicro(get("voltage_avg"));
                const designVoltageVolts = nonNegativeMicro(get("voltage_min_design"));
                const nominalVoltageVolts = designVoltageVolts ?? voltageVolts;
                const directEnergyNowWh = nonNegativeMicro(get("energy_now")), directEnergyFullWh = nonNegativeMicro(get("energy_full"));
                let energyNowWh = directEnergyNowWh, energyFullWh = directEnergyFullWh, energyFullDesignWh = nonNegativeMicro(get("energy_full_design"));
                const chargeNowAh = nonNegativeMicro(get("charge_now")), chargeFullAh = nonNegativeMicro(get("charge_full")), chargeFullDesignAh = nonNegativeMicro(get("charge_full_design"));
                // Capacities are nominal quantities: use one voltage for all three, the
                // firmware's design value when present (as UPower does). With the terminal
                // voltage a charging pack held more than its total from about 88% up.
                if (energyNowWh === null && chargeNowAh !== null && nominalVoltageVolts !== null)
                    energyNowWh = Math.abs(chargeNowAh * nominalVoltageVolts);
                if (energyFullWh === null && chargeFullAh !== null && nominalVoltageVolts !== null)
                    energyFullWh = Math.abs(chargeFullAh * nominalVoltageVolts);
                if (energyFullDesignWh === null && chargeFullDesignAh !== null && nominalVoltageVolts !== null)
                    energyFullDesignWh = Math.abs(chargeFullDesignAh * nominalVoltageVolts);
                const currentAmps = micro(get("current_now")) ?? micro(get("current_avg"));
                let powerWatts = micro(get("power_now"));
                if (powerWatts !== null)
                    powerWatts = Math.abs(powerWatts);
                if (powerWatts === null && currentAmps !== null && (voltageVolts ?? designVoltageVolts) !== null)
                    powerWatts = Math.abs(currentAmps * (voltageVolts ?? designVoltageVolts));
                const capacityRaw = batteryNumber(get("capacity"));
                const directCapacity = capacityRaw !== null && capacityRaw >= 0 && capacityRaw <= 100 ? capacityRaw : null;
                const capacityPercent = safePercent(directCapacity !== null ? directCapacity
                    : directEnergyNowWh !== null && directEnergyFullWh !== null && directEnergyFullWh > 0 ? directEnergyNowWh / directEnergyFullWh * 100
                        : chargeNowAh !== null && chargeFullAh !== null && chargeFullAh > 0 ? chargeNowAh / chargeFullAh * 100
                            : energyNowWh !== null && energyFullWh !== null && energyFullWh > 0 ? energyNowWh / energyFullWh * 100 : null);
                const healthPercent = safePercent(energyFullWh !== null && energyFullDesignWh !== null && energyFullDesignWh > 0
                    ? energyFullWh / energyFullDesignWh * 100 : chargeFullAh !== null && chargeFullDesignAh !== null && chargeFullDesignAh > 0
                    ? Math.abs(chargeFullAh / chargeFullDesignAh * 100) : null);
                const status = CinnaMetrics.safeText(get("status") ?? "Unknown", "Unknown");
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
                const caps = this.capabilities.get(name) ?? new Set();
                caps.add("status");
                if (directCapacity !== null || energyNowWh !== null && energyFullWh !== null || chargeNowAh !== null && chargeFullAh !== null)
                    caps.add("capacity");
                if (nonNegativeMicro(get("energy_now")) !== null || chargeNowAh !== null && nominalVoltageVolts !== null)
                    caps.add("energy.now");
                if (nonNegativeMicro(get("energy_full")) !== null || chargeFullAh !== null && nominalVoltageVolts !== null)
                    caps.add("energy.full");
                if (nonNegativeMicro(get("energy_full_design")) !== null || chargeFullDesignAh !== null && nominalVoltageVolts !== null)
                    caps.add("energy.design");
                if (powerWatts !== null)
                    caps.add("power");
                if (healthPercent !== null)
                    caps.add("health");
                if (cycleRaw !== null && cycleRaw >= 0)
                    caps.add("cycles");
                if (directEmpty !== null || directFull !== null || energyNowWh !== null && powerWatts !== null)
                    caps.add("remaining");
                if (voltageVolts !== null)
                    caps.add("voltage");
                if (currentAmps !== null)
                    caps.add("current");
                this.capabilities.set(name, caps);
                return { id: meta.serial ? `${name.replace(/_\d+$/, "")}:${meta.serial}` : name, name, manufacturer: meta.manufacturer, model: meta.model, status, capacityPercent,
                    energyNowWh, energyFullWh, energyFullDesignWh, powerWatts, voltageVolts, currentAmps,
                    cycleCount: cycleRaw !== null && cycleRaw >= 0 ? Math.round(cycleRaw) : null, healthPercent,
                    timeToEmptySeconds, timeToFullSeconds, capabilities: Array.from(caps).sort() };
            });
            const filtered = batteries.filter((battery) => battery !== null);
            const active = new Set(filtered.map(battery => battery.name));
            for (const id of Array.from(this.metadata.keys()))
                if (!active.has(id))
                    this.metadata.delete(id);
            for (const id of Array.from(this.capabilities.keys()))
                if (!active.has(id))
                    this.capabilities.delete(id);
            return filtered.length ? { batteries: filtered } : null;
        }
    }
    CinnaMetrics.BatteryProvider = BatteryProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    function nonNegativeNumber(text) {
        const value = CinnaMetrics.finiteTelemetryNumber(text);
        return value !== null && value >= 0 ? value : null;
    }
    function domainId(path, name) {
        const base = path.split("/").filter(Boolean).pop() ?? "powercap";
        return `${base}:${CinnaMetrics.safeText(name, base)}`;
    }
    function domainLooksLikePackage(name) {
        return /(?:^|\b)(?:package|pkg)(?:[-_\s]*\d+)?(?:\b|$)/i.test(name);
    }
    function mayBePowercapDirectory(name) {
        if (!name || /^(?:name|enabled|energy_uj|max_energy_range_uj|uevent)$/i.test(name))
            return false;
        if (/^(?:constraint|power|subsystem|device)(?:_|$)/i.test(name))
            return false;
        return true;
    }
    /** Linux powercap reader (Intel/AMD RAPL and other powercap domains). */
    class PowercapProvider {
        constructor(reader) {
            this.reader = reader;
            this.previous = new Map();
            this.discovered = [];
            this.discoveredAt = -Infinity;
        }
        requestRescan() { this.previous.clear(); this.discovered = []; this.discoveredAt = -Infinity; }
        async discover(now) {
            if (now - this.discoveredAt < 60)
                return this.discovered;
            const root = "/sys/class/powercap";
            // sysfs exposes a zone both flat (/intel-rapl:0) and nested
            // (/intel-rapl/intel-rapl:0). Zone names are unique, so visit each once.
            const result = new Set();
            let frontier = [root];
            const seen = new Set();
            for (let depth = 0; depth < 4 && frontier.length; depth++) {
                const next = [];
                for (const parent of frontier) {
                    const names = await this.reader.listFileNames(parent);
                    for (const name of names) {
                        if (!mayBePowercapDirectory(name))
                            continue;
                        const path = `${parent}/${name}`;
                        if (seen.has(name))
                            continue;
                        seen.add(name);
                        const energy = await this.reader.readText(`${path}/energy_uj`);
                        if (energy !== null)
                            result.add(path);
                        // A domain may contain nested subdomains; list only plausible nodes.
                        const children = await this.reader.listFileNames(path);
                        if (children.length && depth < 3)
                            next.push(path);
                    }
                }
                frontier = next;
            }
            this.discovered = Array.from(result).sort();
            this.discoveredAt = now;
            return this.discovered;
        }
        async sample() {
            const paths = await this.discover(this.reader.monotonicSeconds());
            if (!paths.length) {
                this.previous.clear();
                return null;
            }
            const domains = await CinnaMetrics.mapLimit(paths, 4, async (path) => {
                const [nameText, { text: energyText, time: now }, maxText, enabledText] = await Promise.all([
                    this.reader.readText(`${path}/name`), CinnaMetrics.readCounter(this.reader, `${path}/energy_uj`),
                    this.reader.readText(`${path}/max_energy_range_uj`), this.reader.readText(`${path}/enabled`)
                ]);
                const energy = nonNegativeNumber(energyText);
                if (energy === null)
                    return null;
                if (enabledText !== null && enabledText.trim() === "0")
                    return null;
                const name = CinnaMetrics.safeText(nameText ?? path.split("/").pop() ?? "Power", "Power");
                const id = domainId(path, name), max = nonNegativeNumber(maxText);
                const old = this.previous.get(id);
                let powerWatts = null;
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
                        const watts = delta / 1000000 / (now - old.time);
                        if (Number.isFinite(watts) && watts >= 0 && watts < 100000)
                            powerWatts = watts;
                    }
                }
                this.previous.set(id, { energyMicroJoules: energy, maxMicroJoules: max, time: now });
                return { id, name, energyJoules: energy / 1000000,
                    powerWatts: powerWatts !== null && Number.isFinite(powerWatts) && powerWatts >= 0 && powerWatts < 100000 ? powerWatts : null };
            });
            const readable = domains.filter((domain) => domain !== null);
            // intel-rapl-mmio is a second interface to the same package counter: adding
            // both would report twice the real power. Keep it only when it is the only one.
            const isMmio = (domain) => /^intel-rapl-mmio:/.test(domain.id);
            const filtered = readable.filter(domain => !isMmio(domain)
                || !readable.some(other => !isMmio(other) && other.name === domain.name));
            const active = new Set(readable.map(domain => domain.id));
            for (const id of Array.from(this.previous.keys()))
                if (!active.has(id))
                    this.previous.delete(id);
            if (!filtered.length)
                return null;
            const packageDomains = filtered.filter(domain => domainLooksLikePackage(domain.name));
            const packagePowers = packageDomains.map(domain => domain.powerWatts).filter((value) => value !== null);
            return { domains: filtered, packagePowerWatts: packagePowers.length ? packagePowers.reduce((sum, value) => sum + value, 0) : null };
        }
    }
    CinnaMetrics.PowercapProvider = PowercapProvider;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    const EVERYTHING = { everything: true, metrics: new Set() };
    class SensorManager {
        constructor(reader) {
            this.reader = reader;
            this.background = new Map();
            this.registry = new CinnaMetrics.SensorRegistry();
            this.cpu = new CinnaMetrics.CpuProvider(reader);
            this.memory = new CinnaMetrics.MemoryProvider(reader);
            this.network = new CinnaMetrics.NetworkProvider(reader);
            this.storage = new CinnaMetrics.StorageProvider(reader);
            this.hwmon = new CinnaMetrics.HwmonProvider(reader, this.registry);
            this.gpu = new CinnaMetrics.GpuProvider(reader);
            this.battery = new CinnaMetrics.BatteryProvider(reader);
            this.powercap = new CinnaMetrics.PowercapProvider(reader);
        }
        /** Reuses the last reading of something not on screen while it is recent. The
         * second reading is never skipped: it establishes the usage measured as a difference. */
        async recent(slot, needed, action, mark = value => value) {
            const now = this.reader.monotonicSeconds(), last = this.background.get(slot);
            if (!needed && last?.warm && now - last.at < CinnaMetrics.BACKGROUND_REFRESH_SECONDS)
                return mark(last.value);
            const value = await action();
            this.background.set(slot, { value, at: now, warm: last !== undefined });
            return value;
        }
        async sample(networkSelection = "auto", demand = EVERYTHING) {
            const shown = (test) => demand.everything || Array.from(demand.metrics).some(test);
            const cpuTemperature = shown(metric => metric.startsWith("temperature."));
            const sensorNeeded = (sensor) => demand.everything || demand.metrics.has(CinnaMetrics.metricIdForSensor(sensor.id))
                || (cpuTemperature && CinnaMetrics.cpuTemperatureScore(sensor) >= 0);
            const errors = [];
            const safe = async (id, action, fallback) => {
                try {
                    return await action();
                }
                catch (_) {
                    errors.push(id);
                    return fallback;
                }
            };
            // CPU goes first and alone: the other providers' reads would raise the very
            // clock frequencies it is about to measure (see CpuProvider.sample).
            const cpu = await safe("cpu", () => this.cpu.sample(shown(metric => /^cpu\..*frequency/.test(metric))), null);
            const [memory, network, storage, hardware, gpu, battery, powercap] = await Promise.all([
                safe("memory", () => this.memory.sample(), null),
                safe("network", () => this.network.sample(networkSelection), null), safe("storage", () => this.storage.sample(), null),
                safe("hwmon", () => this.hwmon.sample(sensorNeeded), { sensors: [] }),
                safe("gpu", () => this.recent("gpu", shown(metric => metric.startsWith("gpu.")), () => this.gpu.sample(), value => value && { ...value, reused: true }), null),
                safe("battery", () => this.recent("battery", shown(metric => metric.startsWith("battery.")), () => this.battery.sample()), null),
                safe("powercap", () => this.powercap.sample(), null)
            ]);
            return { cpu, memory, network, storage, hardware, gpu, battery, powercap, timestamp: this.reader.monotonicSeconds(), errors };
        }
        requestRescan() {
            this.background.clear();
            this.hwmon.requestRescan();
            this.gpu.requestRescan();
            this.battery.requestRescan();
            this.storage.requestRescan();
            this.powercap.requestRescan();
        }
        dispose() { this.hwmon.dispose(); this.reader.dispose(); }
    }
    CinnaMetrics.SensorManager = SensorManager;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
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
    };
    let domain = "cinnametrics@mykesarria";
    /** Cinnamon installs each Spice's catalog in the user locale directory. */
    function configureTranslations(uuid) {
        domain = uuid || "cinnametrics@mykesarria";
        Gettext.bindtextdomain(domain, `${GLibI18n.get_user_data_dir()}/locale`);
    }
    CinnaMetrics.configureTranslations = configureTranslations;
    function gettext(message) {
        try {
            return Gettext.dgettext(domain, message) || message;
        }
        catch (_) {
            return message;
        }
    }
    function ngettext(singular, plural, count) {
        try {
            return Gettext.dngettext(domain, singular, plural, count) || (count === 1 ? singular : plural);
        }
        catch (_) {
            return count === 1 ? singular : plural;
        }
    }
    function substitute(message, values) {
        let index = 0;
        return message.replace(/%(?:%|s|d)/g, token => {
            if (token === "%%")
                return "%";
            const value = values[index++];
            if (token === "%d")
                return String(Math.trunc(Number(value)));
            return String(value ?? "");
        });
    }
    class I18n {
        /** Translate a complete English source string through the Cinnamon gettext domain. */
        tr(message) { return gettext(message); }
        /** Translate and substitute printf-style %s/%d placeholders. */
        format(message, ...values) { return substitute(gettext(message), values); }
        /** Translate a singular/plural pair and replace %d with the count. */
        plural(singular, plural, count) {
            return substitute(ngettext(singular, plural, count), [count]);
        }
        text(key) { return gettext(EN[key]); }
        sensorLabel(label) {
            const raw = label.trim();
            const temp = /^temp(\d+)$/i.exec(raw);
            if (temp)
                return temp[1] === "1" ? this.tr("Temperature") : this.format("Temperature %s", temp[1]);
            const fan = /^fan(\d+)$/i.exec(raw);
            if (fan)
                return this.format("Fan %s", fan[1]);
            const generic = /^(in|curr|power|energy|freq|humidity)(\d+)$/i.exec(raw);
            if (generic) {
                const names = { in: "Voltage", curr: "Current", power: "Power", energy: "Energy",
                    freq: "Frequency", humidity: "Humidity" };
                return this.format("%s %s", this.tr(names[generic[1].toLowerCase()]), generic[2]);
            }
            return label;
        }
        group(chip) {
            if (/^coretemp/.test(chip))
                return `${this.text("cpuIntel")} · ${chip}`;
            if (/^(k10temp|k8temp|zenpower)/.test(chip))
                return `${this.text("cpuAmd")} · ${chip}`;
            if (/^nvme/.test(chip))
                return `SSD NVMe · ${chip}`;
            if (/^spd5118/.test(chip))
                return `${this.text("memorySensor")} · ${chip}`;
            if (/^iwlwifi/.test(chip))
                return `${this.text("wifi")} · ${chip}`;
            if (/^acpitz/.test(chip))
                return `${this.text("acpi")} · ${chip}`;
            if (/^amdgpu/.test(chip))
                return `AMD GPU · ${chip}`;
            if (/^(nouveau|nvidia)/.test(chip))
                return `NVIDIA GPU · ${chip}`;
            return chip;
        }
        batteryStatus(status) {
            const normalized = status.trim().toLowerCase();
            const labels = {
                charging: "Charging", discharging: "Discharging", full: "Full", "not charging": "Not charging", unknown: "Unknown"
            };
            return labels[normalized] ? this.tr(labels[normalized]) : status;
        }
        networkState(state) {
            const normalized = state.trim().toLowerCase();
            const labels = {
                up: "Up", down: "Down", unknown: "Unknown", dormant: "Dormant", lowerlayerdown: "Lower layer down", testing: "Testing"
            };
            return labels[normalized] ? this.tr(labels[normalized]) : state;
        }
        status(status) { return status === "ok" ? "" : this.text(status); }
    }
    CinnaMetrics.I18n = I18n;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    CinnaMetrics.DEFAULT_APPEARANCE = {
        iconSource: "applet", panelStyle: "icons", popupIcons: true,
        iconFallback: true, iconSize: 0, systemNames: {},
    };
    /** Named icons are probed in the very same theme St uses, not assumed present. */
    CinnaMetrics.ICON_CATALOG = {
        cpu: { file: "cpu-symbolic.svg", names: ["cpu-symbolic", "processor-symbolic", "chip-symbolic", "utilities-system-monitor-symbolic", "xsi-cpu-symbolic"] },
        memory: { file: "memory-symbolic.svg", names: ["memory-symbolic", "ram-symbolic", "media-flash-symbolic", "xsi-ram-symbolic"] },
        temperature: { file: "temperature-symbolic.svg", names: ["temperature-symbolic", "sensors-temperature-symbolic", "thermometer-symbolic", "gnome-sensors-applet-symbolic", "xsi-temperature-symbolic"] },
        download: { file: "download-symbolic.svg", names: ["network-receive-symbolic", "go-down-symbolic", "xsi-network-receive-symbolic", "xsi-go-down-symbolic", "xsi-go-down"] },
        upload: { file: "upload-symbolic.svg", names: ["network-transmit-symbolic", "go-up-symbolic", "xsi-network-transmit-symbolic", "xsi-go-up-symbolic", "xsi-go-up"] },
        network: { file: "network-symbolic.svg", names: ["network-wired-symbolic", "network-workgroup-symbolic", "xsi-network-wired-symbolic"] },
        storage: { file: "storage-symbolic.svg", names: ["drive-harddisk-solidstate-symbolic", "drive-harddisk-symbolic", "xsi-drive-harddisk-solidstate-symbolic", "xsi-drive-harddisk-symbolic"] },
        wifi: { file: "wifi-symbolic.svg", names: ["network-wireless-symbolic", "network-wireless-signal-excellent-symbolic", "xsi-network-wireless-symbolic"] },
        fan: { file: "fan-symbolic.svg", names: ["fan-symbolic", "sensors-fan-symbolic", "xsi-fan-symbolic"] },
        gpu: { file: "gpu-symbolic.svg", names: ["video-display-symbolic", "gpu-symbolic", "computer-symbolic", "xsi-video-display-symbolic"] },
        battery: { file: "battery-symbolic.svg", names: ["battery-good-symbolic", "battery-symbolic", "battery-full-symbolic", "xsi-battery-symbolic"] },
        power: { file: "power-symbolic.svg", names: ["power-profile-balanced-symbolic", "battery-level-100-charging-symbolic", "system-shutdown-symbolic", "xsi-power-profile-balanced-symbolic", "xsi-power-symbolic"] },
        hardware: { file: "hardware-symbolic.svg", names: ["preferences-system-symbolic", "computer-symbolic", "xsi-emblem-system-symbolic"] },
        refresh: { file: "refresh-symbolic.svg", names: ["view-refresh-symbolic", "xsi-view-refresh-symbolic", "xsi-view-refresh"] },
    };
    function validIconName(input) {
        const name = (input ?? "").trim();
        // Preferences accept icon-theme names, never paths, URIs or shell commands.
        return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) && name !== "." && name !== ".." ? name : null;
    }
    CinnaMetrics.validIconName = validIconName;
    function chooseIcon(kind, options, path, hasIcon, fileExists) {
        if (options.iconSource === "none")
            return { type: "text" };
        const spec = CinnaMetrics.ICON_CATALOG[kind];
        if (options.iconSource === "system") {
            const custom = validIconName(options.systemNames[kind]);
            const candidates = custom ? [custom, ...spec.names] : spec.names;
            for (const name of Array.from(new Set(candidates)))
                if (hasIcon(name))
                    return { type: "theme", name };
            if (!options.iconFallback)
                return { type: "text" };
        }
        const file = `${path.replace(/\/$/, "")}/icons/${spec.file}`;
        return path && fileExists(file) ? { type: "file", path: file } : { type: "text" };
    }
    CinnaMetrics.chooseIcon = chooseIcon;
    function hardwareIcon(chip) {
        if (/^(coretemp|k10temp|zenpower|cpu_thermal|cpu-thermal)/i.test(chip))
            return "cpu";
        if (/^(nvme|drivetemp)/i.test(chip))
            return "storage";
        if (/^(spd5118|jc42)/i.test(chip))
            return "memory";
        if (/^(iwlwifi|ath|mt76)/i.test(chip))
            return "wifi";
        if (/^(amdgpu|nouveau|nvidia)/i.test(chip))
            return "gpu";
        return "temperature";
    }
    CinnaMetrics.hardwareIcon = hardwareIcon;
    function effectiveIconSize(configured, automatic, available = Infinity) {
        const auto = Number.isFinite(automatic) && automatic > 0 ? automatic : 16;
        const size = configured > 0 && Number.isFinite(configured)
            ? Math.max(12, Math.min(32, Math.round(configured))) : Math.max(12, Math.min(64, Math.round(auto)));
        // A size chosen for a tall panel would be cut off by a thinner one.
        return available > 0 ? Math.max(12, Math.min(size, Math.floor(available))) : size;
    }
    CinnaMetrics.effectiveIconSize = effectiveIconSize;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    CinnaMetrics.PANEL_LAYOUT_VERSION = 4;
    function bool(value, fallback) { return typeof value === "boolean" ? value : fallback; }
    function integer(value, min, max, fallback) {
        if (value === undefined || value === null || value === "")
            return fallback;
        const number = Math.round(Number(value));
        return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
    }
    function cleanMetric(value) {
        const text = typeof value === "string" ? value.trim() : "";
        return text.length <= 1024 ? text : text.slice(0, 1024);
    }
    function cleanLabel(value) {
        const text = typeof value === "string" ? value.trim() : "";
        return text.length <= 80 ? text : text.slice(0, 80);
    }
    function normalizePanelLayout(value) {
        if (!Array.isArray(value))
            return [];
        const result = [];
        const usedIds = new Set();
        for (const raw of value.slice(0, 64)) {
            if (!raw || typeof raw !== "object")
                continue;
            const row = raw;
            const metric = cleanMetric(row.metric);
            if (!metric)
                continue;
            let uid = typeof row.uid === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(row.uid) ? row.uid : `legacy-${result.length}`;
            const baseUid = uid;
            let duplicate = 0;
            while (usedIds.has(uid))
                uid = `${baseUid.slice(0, 105)}-copy-${++duplicate}`;
            usedIds.add(uid);
            const labelMode = integer(row.labelMode, 0, 2, bool(row.showLabel, false) ? 1 : 0);
            result.push({ uid, labelMode, metric, enabled: bool(row.enabled, true), label: cleanLabel(row.label), showLabel: bool(row.showLabel, false),
                icon: integer(row.icon, 0, 3, 0),
                format: integer(row.format, 0, 9, 0),
                precision: integer(row.precision, -1, 3, -1) });
        }
        return result;
    }
    CinnaMetrics.normalizePanelLayout = normalizePanelLayout;
    let nextUid = 0;
    function newPanelUid() { return `metric-${Date.now().toString(36)}-${(++nextUid).toString(36)}`; }
    CinnaMetrics.newPanelUid = newPanelUid;
    function defaultMetricPrecision(metric) {
        const id = metric.toLowerCase();
        // Temperatures and percentages are glanceable status values: integers are
        // cleaner by default. Users can still opt into 1-3 decimals per metric.
        if (id.includes("temperature") || /(?:^|\.)(?:usage|percent|utilization|quality|health|capacity)(?:\.|$)/.test(id))
            return 0;
        // Preserve useful fractional detail for clocks, byte quantities and load.
        if (/(?:frequency|clock)/.test(id) || /bytes(?:\.|$)/.test(id) || /^cpu\.load\./.test(id))
            return 2;
        if (/latency/.test(id) || /(?:power|energy)/.test(id))
            return 1;
        if (/(?:voltage|current)/.test(id))
            return 2;
        return 0;
    }
    CinnaMetrics.defaultMetricPrecision = defaultMetricPrecision;
    function defaultPanelMetric(metric, label = "") {
        return { uid: newPanelUid(), labelMode: 0, metric, enabled: true, label, showLabel: false, icon: 0, format: 0,
            precision: -1 };
    }
    CinnaMetrics.defaultPanelMetric = defaultPanelMetric;
    /** Upgrade only the untouched v2 stock layout. Customized layouts are never
     * rewritten: users who deliberately chose the selected/primary sensor keep it. */
    function migrateDefaultTemperatureV3(input) {
        const layout = normalizePanelLayout(input);
        const oldStock = ["cpu.total.usage", "memory.used.percent", "temperature.selected", "network.selected.download", "network.selected.upload"];
        const untouched = layout.length === oldStock.length && layout.every((row, index) => row.metric === oldStock[index]
            && row.enabled && !row.label && row.labelMode === 0 && !row.showLabel && row.icon === 0 && row.format === 0 && row.precision === 0);
        if (!untouched)
            return layout;
        return layout.map(row => row.metric === "temperature.selected"
            ? { ...row, metric: "temperature.cpu.average", precision: 0 }
            : row);
    }
    CinnaMetrics.migrateDefaultTemperatureV3 = migrateDefaultTemperatureV3;
    /** v4 turns the former implicit numeric defaults into a real inheritance
     * state. Values which differed from the old default remain explicit. */
    function migrateDefaultPrecisionV4(input) {
        return normalizePanelLayout(input).map(row => row.precision === defaultMetricPrecision(row.metric)
            ? { ...row, precision: -1 } : row);
    }
    CinnaMetrics.migrateDefaultPrecisionV4 = migrateDefaultPrecisionV4;
    function migrateLegacyPanel(options) {
        const layout = [];
        if (options.showCpu)
            layout.push(defaultPanelMetric("cpu.total.usage"));
        if (options.showMemory)
            layout.push(defaultPanelMetric(options.memoryFormat === "used" ? "memory.used.bytes"
                : options.memoryFormat === "used-total" ? "memory.used-total" : "memory.used.percent"));
        if (options.showTemperature)
            layout.push(defaultPanelMetric("temperature.cpu.average"));
        if (options.showNetwork) {
            layout.push(defaultPanelMetric("network.selected.download"));
            layout.push(defaultPanelMetric("network.selected.upload"));
        }
        return layout;
    }
    CinnaMetrics.migrateLegacyPanel = migrateLegacyPanel;
    /** Popup toggling preserves customization. Re-activation appends after the active items.
     * Imported duplicates are treated as one checkbox: all copies hide/show together. */
    function toggleMetricInLayout(input, metric) {
        const layout = normalizePanelLayout(input);
        const matching = layout.filter(row => row.metric === metric);
        if (matching.some(row => row.enabled))
            return layout.map(row => row.metric === metric ? { ...row, enabled: false } : row);
        if (matching.length)
            return [...layout.filter(row => row.metric !== metric), ...matching.map(row => ({ ...row, enabled: true }))];
        if (layout.length >= 64)
            return layout; // Never evict somebody else's customized metric.
        return [...layout, defaultPanelMetric(metric)];
    }
    CinnaMetrics.toggleMetricInLayout = toggleMetricInLayout;
    function panelLayoutEquals(a, b) {
        return JSON.stringify(a) === JSON.stringify(b);
    }
    CinnaMetrics.panelLayoutEquals = panelLayoutEquals;
    function pinnedMetricIds(layout) {
        return new Set(layout.filter(row => row.enabled).map(row => row.metric));
    }
    CinnaMetrics.pinnedMetricIds = pinnedMetricIds;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    function compatibleMetricFormats(kind) {
        if (kind === "bytes")
            return [0, 2, 3, 4, 8, 9];
        if (kind === "percent")
            return [0, 1];
        if (kind === "temperature")
            return [0, 5];
        if (kind === "rate")
            return [0, 6];
        if (kind === "iops" || kind === "rpm" || kind === "number" || kind === "frequency" || kind === "power"
            || kind === "voltage" || kind === "current" || kind === "energy" || kind === "duration" || kind === "dbm"
            || kind === "mbps" || kind === "latency")
            return [0, 7];
        return [0];
    }
    CinnaMetrics.compatibleMetricFormats = compatibleMetricFormats;
    const ok = (value, alarm = false) => ({ value, status: value === null ? "unavailable" : "ok", alarm });
    const unavailable = () => ({ value: null, status: "unavailable" });
    function cpuAverageTemperature(readings) {
        const eligible = readings.filter(reading => reading.sensor.kind === "temperature" && reading.status === "ok"
            && reading.value !== null && CinnaMetrics.cpuTemperatureScore(reading.sensor) >= 0);
        if (!eligible.length)
            return null;
        const coreLike = eligible.filter(reading => /(?:^|\b)(?:core\s*\d+|tccd\s*\d+|ccd\s*\d+)(?:\b|$)/i.test(reading.sensor.label));
        // Prefer averaging per-core/CCD readings. If a driver exposes only one CPU
        // temperature (common on laptops/APUs), the mean of that one reading is
        // still useful. Package/Tdie/Tctl are the final CPU-only fallback.
        const nonPackage = eligible.filter(reading => !/(?:package|tdie|tctl|die)/i.test(reading.sensor.label));
        const primary = CinnaMetrics.pickPrimaryTemperature(eligible, "auto");
        const candidates = coreLike.length ? coreLike : nonPackage.length ? nonPackage : primary ? [primary] : [];
        if (!candidates.length)
            return null;
        return candidates.reduce((sum, reading) => sum + reading.value, 0) / candidates.length;
    }
    CinnaMetrics.cpuAverageTemperature = cpuAverageTemperature;
    function cpuAverageTemperatureAlarm(readings) {
        return readings.some(reading => reading.sensor.kind === "temperature" && reading.status === "ok" && reading.value !== null
            && CinnaMetrics.cpuTemperatureScore(reading.sensor) >= 0 && reading.alarm);
    }
    CinnaMetrics.cpuAverageTemperatureAlarm = cpuAverageTemperatureAlarm;
    function sensorMetricId(sensorId) { return `sensor:${sensorId}`; }
    function metricIdForSensor(sensorId) { return sensorMetricId(sensorId); }
    CinnaMetrics.metricIdForSensor = metricIdForSensor;
    function metricIdForCpuCore(coreId) { return `cpu.core.${coreId}.usage`; }
    CinnaMetrics.metricIdForCpuCore = metricIdForCpuCore;
    function metricIdForCpuCoreFrequency(coreId) { return `cpu.core.${coreId}.frequency`; }
    CinnaMetrics.metricIdForCpuCoreFrequency = metricIdForCpuCoreFrequency;
    function metricIdForNetworkInterface(name, suffix) {
        return `network.iface.${encodeURIComponent(name)}.${suffix}`;
    }
    CinnaMetrics.metricIdForNetworkInterface = metricIdForNetworkInterface;
    function metricIdForStorageMount(path, suffix) {
        return `storage.mount.${encodeURIComponent(path)}.${suffix}`;
    }
    CinnaMetrics.metricIdForStorageMount = metricIdForStorageMount;
    /**
     * Readable name for a block device. Device-mapper nodes say nothing by
     * themselves ("dm-0"), and an unlocked LUKS volume is called "luks-<uuid>":
     * prefer where it is mounted, then a human mapper name ("vg-root").
     */
    function storageDeviceTitle(device, storage, i18n) {
        if (!/^dm-\d+$/.test(device.name))
            return device.displayName || device.name;
        const mapper = device.displayName ?? "";
        if (mapper && !/^luks-[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(mapper))
            return `${mapper} (${device.name})`;
        const mounted = (storage?.mounts ?? [])
            // btrfs mounts have no block device number, only the mapper name.
            .filter(mount => mount.deviceName === device.name || (mapper !== "" && mount.deviceName === mapper))
            .map(mount => mount.path).sort((a, b) => a.length - b.length)[0];
        const removable = mounted ? /^(?:\/run)?\/media\/[^/]+\/(.+)$/.exec(mounted) : null;
        const title = removable ? removable[1] : mounted ?? (mapper ? i18n.tr("Encrypted volume") : "");
        return title ? `${title} (${device.name})` : device.name;
    }
    CinnaMetrics.storageDeviceTitle = storageDeviceTitle;
    function metricIdForStorageDevice(name, suffix) { return `storage.device.${encodeURIComponent(name)}.${suffix}`; }
    CinnaMetrics.metricIdForStorageDevice = metricIdForStorageDevice;
    function metricIdForGpu(id, suffix) { return `gpu.${encodeURIComponent(id)}.${suffix}`; }
    CinnaMetrics.metricIdForGpu = metricIdForGpu;
    function metricIdForBattery(id, suffix) { return `battery.${encodeURIComponent(id)}.${suffix}`; }
    CinnaMetrics.metricIdForBattery = metricIdForBattery;
    function metricIdForPowerDomain(id, suffix) { return `powercap.${encodeURIComponent(id)}.${suffix}`; }
    CinnaMetrics.metricIdForPowerDomain = metricIdForPowerDomain;
    function sensorValueKind(sensor) {
        return sensor.kind === "temperature" ? "temperature" : sensor.kind === "fan" ? "rpm" : sensor.kind === "voltage" ? "voltage"
            : sensor.kind === "current" ? "current" : sensor.kind === "power" ? "power" : sensor.kind === "energy" ? "energy"
                : sensor.kind === "humidity" ? "percent" : "frequency";
    }
    function sensorIcon(sensor) {
        return sensor.kind === "fan" ? "fan" : sensor.kind === "power" || sensor.kind === "energy" ? "power"
            : sensor.kind === "temperature" ? CinnaMetrics.hardwareIcon(sensor.group) : "hardware";
    }
    /** Providers expose raw state; this registry turns it into stable user-selectable metrics. */
    class MetricRegistry {
        constructor() {
            this.definitions = new Map();
            this.migrations = new Map();
            this.structureSignature = "";
            this.changes = 0;
        }
        /** Changes whenever metrics are added, removed or renamed. */
        get revision() { return this.changes; }
        update(snapshot, options, i18n) {
            const signature = JSON.stringify([
                i18n.tr("Processor"),
                (snapshot.cpu?.cores ?? []).map(core => [core.id, core.label]),
                (snapshot.storage?.mounts ?? []).map(mount => mount.path),
                (snapshot.storage?.devices ?? []).map(device => [device.stableId, device.name, storageDeviceTitle(device, snapshot.storage, i18n)]),
                (snapshot.network?.interfaces ?? []).map(iface => [iface.name, Boolean(iface.wireless), Boolean(iface.speedCapable), Boolean(iface.wirelessQualityEstimated)]),
                snapshot.network?.selected ?? [],
                (snapshot.powercap?.domains ?? []).map(domain => [domain.id, domain.name]),
                (snapshot.gpu?.devices ?? []).map(gpu => [gpu.id, gpu.name, gpu.memoryKind, gpu.fanPercentKind, gpu.capabilities ?? [],
                    gpu.telemetry?.usage?.quality ?? null, gpu.telemetry?.usage?.source ?? null]),
                (snapshot.battery?.batteries ?? []).map(battery => [battery.id, battery.model, battery.name, battery.capabilities ?? []]),
                snapshot.hardware.sensors.map(reading => [reading.sensor.id, reading.sensor.group, reading.sensor.label, reading.sensor.kind])
            ]);
            if (signature === this.structureSignature)
                return;
            this.structureSignature = signature;
            this.changes++;
            this.migrations.clear();
            const defs = [];
            const text = (en) => i18n.tr(en);
            const add = (definition) => { defs.push(definition); };
            const migrate = (legacy, current) => { if (legacy !== current && !this.migrations.has(legacy))
                this.migrations.set(legacy, current); };
            add({ id: "cpu.total.usage", label: text("Total CPU - usage"), shortLabel: "CPU", group: text("Processor"), icon: "cpu", valueKind: "percent", resolve: s => ok(s.cpu?.percent ?? null) });
            add({ id: "cpu.frequency.average", label: text("CPU - logical CPU average frequency"), shortLabel: text("CPU MHz"), group: text("Processor"), icon: "cpu", valueKind: "frequency", resolve: s => ok(s.cpu?.frequencyAverageMHz ?? null) });
            const packagePowerCapable = (snapshot.powercap?.domains ?? []).some(domain => /(?:^|\b)(?:package|pkg)(?:[-_\s]*\d+)?(?:\b|$)/i.test(domain.name));
            if (packagePowerCapable)
                add({ id: "cpu.power.package", label: text("CPU - package power"), shortLabel: "CPU W", group: text("Processor"), icon: "power", valueKind: "power", resolve: s => ok(s.powercap?.packagePowerWatts ?? null) });
            add({ id: "cpu.load.1", label: text("Load average - 1 min"), shortLabel: text("Load 1"), group: text("Processor"), icon: "cpu", valueKind: "number", resolve: s => ok(s.cpu?.load1 ?? null) });
            add({ id: "cpu.load.5", label: text("Load average - 5 min"), shortLabel: text("Load 5"), group: text("Processor"), icon: "cpu", valueKind: "number", resolve: s => ok(s.cpu?.load5 ?? null) });
            add({ id: "cpu.load.15", label: text("Load average - 15 min"), shortLabel: text("Load 15"), group: text("Processor"), icon: "cpu", valueKind: "number", resolve: s => ok(s.cpu?.load15 ?? null) });
            add({ id: "system.uptime", label: text("System - uptime"), shortLabel: text("Uptime"), group: text("System"), icon: "hardware", valueKind: "duration", resolve: s => ok(s.cpu?.uptimeSeconds ?? null) });
            for (const core of snapshot.cpu?.cores ?? []) {
                const id = core.id;
                add({ id: metricIdForCpuCore(id), label: i18n.format("%s - usage", core.label), shortLabel: core.label.replace(/\s+/g, ""), group: text("Processor"), icon: "cpu", valueKind: "percent", resolve: s => ok(s.cpu?.cores.find(item => item.id === id)?.percent ?? null) });
                add({ id: metricIdForCpuCoreFrequency(id), label: i18n.format("%s - frequency", core.label), shortLabel: `${core.label.replace(/\s+/g, "")} MHz`, group: text("Processor"), icon: "cpu", valueKind: "frequency",
                    resolve: s => ok(s.cpu?.cores.find(item => item.id === id)?.frequencyMHz ?? null) });
            }
            add({ id: "temperature.selected", label: text("Selected temperature"), shortLabel: "TEMP", group: text("Temperature"), icon: "temperature", valueKind: "temperature",
                resolve: (s, o) => {
                    const reading = CinnaMetrics.pickPrimaryTemperature(s.hardware.sensors, o.temperatureSensor);
                    return reading ? { value: reading.status === "ok" ? reading.value : null, status: reading.status, alarm: reading.alarm } : unavailable();
                } });
            add({ id: "temperature.cpu.primary", label: text("CPU - primary temperature"), shortLabel: "CPU TEMP", group: text("Temperature"), icon: "temperature", valueKind: "temperature",
                resolve: s => {
                    const reading = CinnaMetrics.pickPrimaryTemperature(s.hardware.sensors, "auto");
                    return reading ? { value: reading.status === "ok" ? reading.value : null, status: reading.status, alarm: reading.alarm } : unavailable();
                } });
            add({ id: "temperature.cpu.average", label: text("CPU - average temperature"), shortLabel: "CPU AVG", group: text("Temperature"), icon: "temperature", valueKind: "temperature", resolve: s => ok(cpuAverageTemperature(s.hardware.sensors), cpuAverageTemperatureAlarm(s.hardware.sensors)) });
            add({ id: "memory.used.percent", label: text("RAM usage (%)"), shortLabel: "RAM", group: text("Memory"), icon: "memory", valueKind: "percent", resolve: s => ok(s.memory?.percent ?? null) });
            add({ id: "memory.used.bytes", label: text("RAM used"), shortLabel: text("RAM used"), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.usedBytes ?? null) });
            add({ id: "memory.total.bytes", label: text("RAM total"), shortLabel: text("RAM total"), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.totalBytes ?? null) });
            add({ id: "memory.available.bytes", label: text("RAM available"), shortLabel: text("RAM avail."), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.availableBytes ?? null) });
            add({ id: "memory.used-total", label: text("RAM used / total"), shortLabel: "RAM", group: text("Memory"), icon: "memory", valueKind: "text", resolve: s => s.memory ? ok(`${CinnaMetrics.formatBytes(s.memory.usedBytes)}/${CinnaMetrics.formatBytes(s.memory.totalBytes)}`) : unavailable() });
            add({ id: "swap.used.bytes", label: text("Swap - used"), shortLabel: "Swap", group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.swapUsedBytes ?? null) });
            add({ id: "swap.total.bytes", label: text("Swap - total"), shortLabel: text("Swap total"), group: text("Memory"), icon: "memory", valueKind: "bytes", resolve: s => ok(s.memory?.swapTotalBytes ?? null) });
            add({ id: "storage.root.used.percent", label: text("Usage of / (%)"), shortLabel: text("DISK"), group: text("Storage"), icon: "storage", valueKind: "percent", resolve: s => ok(s.storage?.root?.usedPercent ?? null) });
            add({ id: "storage.root.used.bytes", label: text("Used on /"), shortLabel: text("Used"), group: text("Storage"), icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.root?.usedBytes ?? null) });
            add({ id: "storage.root.free.bytes", label: text("Free on /"), shortLabel: text("Free"), group: text("Storage"), icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.root?.freeBytes ?? null) });
            add({ id: "storage.root.total.bytes", label: text("Size of /"), shortLabel: text("Total"), group: text("Storage"), icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.root?.totalBytes ?? null) });
            add({ id: "storage.root.read.rate", label: text("Root disk - read"), shortLabel: text("Read"), group: text("Storage"), icon: "storage", valueKind: "rate", resolve: s => ok(s.storage?.root?.readBytesPerSecond ?? null) });
            add({ id: "storage.root.write.rate", label: text("Root disk - write"), shortLabel: text("Write"), group: text("Storage"), icon: "storage", valueKind: "rate", resolve: s => ok(s.storage?.root?.writeBytesPerSecond ?? null) });
            add({ id: "storage.root.read.iops", label: text("Root disk - reads per second"), shortLabel: "R IOPS", group: text("Storage"), icon: "storage", valueKind: "iops", resolve: s => ok(s.storage?.root?.readsPerSecond ?? null) });
            add({ id: "storage.root.write.iops", label: text("Root disk - writes per second"), shortLabel: "W IOPS", group: text("Storage"), icon: "storage", valueKind: "iops", resolve: s => ok(s.storage?.root?.writesPerSecond ?? null) });
            add({ id: "storage.root.utilization", label: text("Root disk - activity (%)"), shortLabel: "I/O", group: text("Storage"), icon: "storage", valueKind: "percent", resolve: s => ok(s.storage?.root?.utilizationPercent ?? null) });
            add({ id: "storage.root.read.latency", label: text("Root disk - read latency"), shortLabel: "R LAT", group: text("Storage"), icon: "storage", valueKind: "latency", resolve: s => ok(s.storage?.root?.readLatencyMs ?? null) });
            add({ id: "storage.root.write.latency", label: text("Root disk - write latency"), shortLabel: "W LAT", group: text("Storage"), icon: "storage", valueKind: "latency", resolve: s => ok(s.storage?.root?.writeLatencyMs ?? null) });
            for (const mount of snapshot.storage?.mounts ?? []) {
                const group = i18n.format("Filesystem · %s", mount.path), path = mount.path;
                add({ id: metricIdForStorageMount(path, "usage"), label: `${path} - ${text("usage")}`, shortLabel: `${path} %`, group, icon: "storage", valueKind: "percent", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.usedPercent ?? null) });
                add({ id: metricIdForStorageMount(path, "used"), label: `${path} - ${text("used")}`, shortLabel: `${path} ${text("used")}`, group, icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.usedBytes ?? null) });
                add({ id: metricIdForStorageMount(path, "free"), label: `${path} - ${text("free")}`, shortLabel: `${path} ${text("free")}`, group, icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.freeBytes ?? null) });
                add({ id: metricIdForStorageMount(path, "total"), label: `${path} - ${text("total")}`, shortLabel: `${path} ${text("total")}`, group, icon: "storage", valueKind: "bytes", resolve: s => ok(s.storage?.mounts?.find(item => item.path === path)?.totalBytes ?? null) });
            }
            for (const device of snapshot.storage?.devices ?? []) {
                const name = storageDeviceTitle(device, snapshot.storage, i18n), stable = device.stableId || device.name;
                const group = i18n.format("Disk · %s", name);
                for (const [suffix, label, short, kind, getter] of [
                    ["read.rate", text("read"), `${name} R`, "rate", (d) => d.readBytesPerSecond],
                    ["write.rate", text("write"), `${name} W`, "rate", (d) => d.writeBytesPerSecond],
                    ["read.iops", text("Read IOPS"), `${name} R IOPS`, "iops", (d) => d.readsPerSecond],
                    ["write.iops", text("Write IOPS"), `${name} W IOPS`, "iops", (d) => d.writesPerSecond],
                    ["utilization", text("activity"), `${name} I/O`, "percent", (d) => d.utilizationPercent],
                    ["read.latency", text("read latency"), `${name} R LAT`, "latency", (d) => d.readLatencyMs ?? null],
                    ["write.latency", text("write latency"), `${name} W LAT`, "latency", (d) => d.writeLatencyMs ?? null]
                ]) {
                    const currentId = metricIdForStorageDevice(stable, suffix);
                    migrate(metricIdForStorageDevice(device.name, suffix), currentId);
                    add({ id: currentId, label: `${name} - ${label}`, shortLabel: short, group, icon: "storage", valueKind: kind,
                        resolve: s => { const d = s.storage?.devices.find(item => item.stableId === stable); return ok(d ? getter(d) : null); } });
                }
            }
            add({ id: "network.selected.download", label: text("Selected network - download"), shortLabel: "↓", group: text("Network"), icon: "download", valueKind: "rate", resolve: s => ok(s.network?.rxBytesPerSecond ?? null) });
            add({ id: "network.selected.upload", label: text("Selected network - upload"), shortLabel: "↑", group: text("Network"), icon: "upload", valueKind: "rate", resolve: s => ok(s.network?.txBytesPerSecond ?? null) });
            add({ id: "network.selected.received", label: text("Selected network - total received"), shortLabel: "RX", group: text("Network"), icon: "download", valueKind: "bytes", resolve: s => ok(s.network?.rxBytesTotal ?? null) });
            add({ id: "network.selected.sent", label: text("Selected network - total sent"), shortLabel: "TX", group: text("Network"), icon: "upload", valueKind: "bytes", resolve: s => ok(s.network?.txBytesTotal ?? null) });
            const selectedInterfaces = (snapshot.network?.selected ?? []).map(name => snapshot.network?.interfaces.find(item => item.name === name) ?? null)
                .filter((item) => item !== null);
            // Keep the "selected network" link/signal metrics registered while ANY
            // interface can provide them: when the default route moves (cable plugged,
            // Wi-Fi off) a pinned Wi-Fi signal keeps its icon and reads unavailable,
            // instead of turning into a "missing sensor" cell.
            const anyInterface = (pick) => selectedInterfaces.some(pick) || (snapshot.network?.interfaces ?? []).some(pick);
            if (anyInterface(item => Boolean(item.speedCapable)))
                add({ id: "network.selected.speed", label: text("Selected network - link speed"), shortLabel: "LINK", group: text("Network"), icon: "network", valueKind: "mbps",
                    resolve: s => {
                        const selected = s.network?.selected;
                        if (!selected || selected.length !== 1)
                            return unavailable();
                        const current = s.network?.interfaces.find(item => item.name === selected[0]);
                        return current?.speedCapable ? ok(current.speedMbps ?? null) : unavailable();
                    } });
            if (anyInterface(item => Boolean(item.wireless)))
                add({ id: "network.selected.signal", label: text("Selected network - Wi-Fi signal"), shortLabel: "Wi-Fi", group: text("Network"), icon: "wifi", valueKind: "dbm",
                    resolve: s => {
                        const selected = s.network?.selected;
                        if (!selected || selected.length !== 1)
                            return unavailable();
                        const current = s.network?.interfaces.find(item => item.name === selected[0]);
                        return current?.wireless ? ok(current.wirelessSignalDbm ?? null) : unavailable();
                    } });
            for (const iface of snapshot.network?.interfaces ?? []) {
                const name = iface.name, group = i18n.format("Network · %s", name);
                add({ id: metricIdForNetworkInterface(name, "download"), label: `${name} - ${text("download")}`, shortLabel: `${name} ↓`, group, icon: "download", valueKind: "rate", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.rxBytesPerSecond ?? null) });
                add({ id: metricIdForNetworkInterface(name, "upload"), label: `${name} - ${text("upload")}`, shortLabel: `${name} ↑`, group, icon: "upload", valueKind: "rate", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.txBytesPerSecond ?? null) });
                add({ id: metricIdForNetworkInterface(name, "received"), label: `${name} - ${text("total received")}`, shortLabel: `${name} RX`, group, icon: "download", valueKind: "bytes", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.rxBytes ?? null) });
                add({ id: metricIdForNetworkInterface(name, "sent"), label: `${name} - ${text("total sent")}`, shortLabel: `${name} TX`, group, icon: "upload", valueKind: "bytes", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.txBytes ?? null) });
                if (iface.speedCapable)
                    add({ id: metricIdForNetworkInterface(name, "speed"), label: `${name} - ${text("link speed")}`, shortLabel: `${name} LINK`, group, icon: "network", valueKind: "mbps", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.speedMbps ?? null) });
                if (iface.wireless) {
                    const qualityLabel = iface.wirelessQualityEstimated ? text("Wi-Fi quality (estimate)") : text("Wi-Fi quality");
                    add({ id: metricIdForNetworkInterface(name, "signal"), label: `${name} - ${text("Wi-Fi signal")}`, shortLabel: `${name} dBm`, group, icon: "wifi", valueKind: "dbm", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.wirelessSignalDbm ?? null) });
                    add({ id: metricIdForNetworkInterface(name, "quality"), label: `${name} - ${qualityLabel}`, shortLabel: `${name} Wi-Fi`, group, icon: "wifi", valueKind: "percent", resolve: s => ok(s.network?.interfaces.find(item => item.name === name)?.wirelessQualityPercent ?? null) });
                }
            }
            for (const domain of snapshot.powercap?.domains ?? []) {
                const id = domain.id, group = i18n.format("Power · %s", domain.name);
                const get = (s) => s.powercap?.domains.find(item => item.id === id) ?? null;
                add({ id: metricIdForPowerDomain(id, "power"), label: `${domain.name} - ${text("power")}`, shortLabel: `${domain.name} W`, group, icon: "power", valueKind: "power", resolve: s => ok(get(s)?.powerWatts ?? null) });
                add({ id: metricIdForPowerDomain(id, "energy"), label: `${domain.name} - ${text("accumulated energy")}`, shortLabel: `${domain.name} J`, group, icon: "power", valueKind: "energy", resolve: s => ok(get(s)?.energyJoules ?? null) });
            }
            for (const gpu of snapshot.gpu?.devices ?? []) {
                const id = gpu.id, group = `GPU · ${gpu.name}`;
                const get = (s) => s.gpu?.devices.find(item => item.id === id) ?? null;
                const gpuValue = (s, value) => get(s)?.runtimeStatus === "suspended" ? { value: null, status: "suspended" } : ok(value ?? null);
                const caps = new Set(gpu.capabilities ?? [
                    ...(gpu.usagePercent !== null ? ["usage"] : []),
                    ...(gpu.memoryUsedBytes !== null ? ["memory.used"] : []), ...(gpu.memoryTotalBytes !== null ? ["memory.total"] : []),
                    ...(gpu.coreClockMHz !== null ? ["clock.core"] : []), ...(gpu.memoryClockMHz !== null ? ["clock.memory"] : []),
                    ...(gpu.temperatureCelsius !== null ? ["temperature"] : []), ...(gpu.powerWatts !== null ? ["power"] : []),
                    ...(gpu.fanRpm !== null ? ["fan.rpm"] : []), ...(gpu.fanPercent !== null ? ["fan.percent"] : [])
                ]);
                const memoryName = gpu.memoryKind === "gtt" ? "GTT" : gpu.memoryKind === "shared" ? text("Shared memory") : "VRAM";
                const addGpu = (suffix, definition) => {
                    if (!caps.has(suffix))
                        return;
                    const currentId = metricIdForGpu(id, suffix);
                    const short = CinnaMetrics.shortPciAddress(gpu.pciAddress);
                    if (short && gpu.pciAddress && id.endsWith(gpu.pciAddress)) {
                        const legacyHardwareId = `${id.slice(0, -gpu.pciAddress.length)}${short}`;
                        migrate(metricIdForGpu(legacyHardwareId, suffix), currentId);
                    }
                    add({ id: currentId, ...definition });
                };
                const derivedUsage = gpu.telemetry?.usage?.quality === "derived";
                addGpu("usage", { label: `${gpu.name} - ${derivedUsage ? text("Activity (non-idle)") : text("usage")}`, shortLabel: "GPU", group, icon: "gpu", valueKind: "percent", resolve: s => gpuValue(s, get(s)?.usagePercent) });
                addGpu("memory.used", { label: `${gpu.name} - ${memoryName} ${text("used")}`, shortLabel: memoryName, group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.memoryUsedBytes) });
                addGpu("memory.total", { label: `${gpu.name} - ${memoryName} ${text("total")}`, shortLabel: `${memoryName} ${text("total")}`, group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.memoryTotalBytes) });
                addGpu("memory.usage", { label: `${gpu.name} - ${text("memory activity")}`, shortLabel: `${memoryName} %`, group, icon: "gpu", valueKind: "percent", resolve: s => gpuValue(s, get(s)?.memoryUsagePercent) });
                addGpu("memory.shared.used", { label: `${gpu.name} - GTT ${text("used")}`, shortLabel: "GTT", group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.sharedMemoryUsedBytes) });
                addGpu("memory.shared.total", { label: `${gpu.name} - GTT ${text("total")}`, shortLabel: `GTT ${text("total")}`, group, icon: "gpu", valueKind: "bytes", resolve: s => gpuValue(s, get(s)?.sharedMemoryTotalBytes) });
                addGpu("clock.core", { label: `${gpu.name} - ${text("actual clock")}`, shortLabel: "GPU MHz", group, icon: "gpu", valueKind: "frequency", zeroMeansIdle: true, resolve: s => gpuValue(s, get(s)?.coreClockMHz) });
                addGpu("clock.requested", { label: `${gpu.name} - ${text("requested clock")}`, shortLabel: "GPU req", group, icon: "gpu", valueKind: "frequency", resolve: s => gpuValue(s, get(s)?.requestedCoreClockMHz) });
                addGpu("clock.memory", { label: `${gpu.name} - ${text("memory clock")}`, shortLabel: "VRAM MHz", group, icon: "gpu", valueKind: "frequency", resolve: s => gpuValue(s, get(s)?.memoryClockMHz) });
                addGpu("temperature", { label: `${gpu.name} - ${text("temperature")}`, shortLabel: "GPU TEMP", group, icon: "gpu", valueKind: "temperature", resolve: s => gpuValue(s, get(s)?.temperatureCelsius) });
                addGpu("power", { label: `${gpu.name} - ${text("power")}`, shortLabel: "GPU W", group, icon: "power", valueKind: "power", resolve: s => gpuValue(s, get(s)?.powerWatts) });
                addGpu("fan.rpm", { label: `${gpu.name} - ${text("Fan RPM")}`, shortLabel: "GPU FAN", group, icon: "fan", valueKind: "rpm", resolve: s => gpuValue(s, get(s)?.fanRpm) });
                addGpu("fan.percent", { label: `${gpu.name} - ${gpu.fanPercentKind === "pwm" ? text("PWM / fan duty") : text("Fan")} %`, shortLabel: gpu.fanPercentKind === "pwm" ? "GPU PWM" : "GPU FAN", group, icon: "fan", valueKind: "percent", resolve: s => gpuValue(s, get(s)?.fanPercent) });
            }
            for (const battery of snapshot.battery?.batteries ?? []) {
                const id = battery.id, name = battery.model || battery.name, group = i18n.format("Battery · %s", name);
                const get = (s) => s.battery?.batteries.find(item => item.id === id) ?? null;
                const caps = new Set(battery.capabilities ?? [
                    ...(battery.capacityPercent !== null ? ["capacity"] : []), "status",
                    ...(battery.energyNowWh !== null ? ["energy.now"] : []), ...(battery.energyFullWh !== null ? ["energy.full"] : []),
                    ...(battery.energyFullDesignWh !== null ? ["energy.design"] : []), ...(battery.powerWatts !== null ? ["power"] : []),
                    ...(battery.healthPercent !== null ? ["health"] : []), ...(battery.cycleCount !== null ? ["cycles"] : []),
                    ...(battery.timeToEmptySeconds !== null || battery.timeToFullSeconds !== null ? ["remaining"] : []),
                    ...(battery.voltageVolts !== null ? ["voltage"] : []), ...(battery.currentAmps !== null ? ["current"] : [])
                ]);
                const addBattery = (suffix, definition) => { if (caps.has(suffix))
                    add({ id: metricIdForBattery(id, suffix), ...definition }); };
                addBattery("capacity", { label: `${name} - ${text("charge")}`, shortLabel: "BAT", group, icon: "battery", valueKind: "percent", resolve: s => ok(get(s)?.capacityPercent ?? null) });
                addBattery("status", { label: `${name} - ${text("status")}`, shortLabel: "BAT", group, icon: "battery", valueKind: "text", resolve: s => { const value = get(s)?.status ?? null; return ok(value === null ? null : i18n.batteryStatus(value)); } });
                addBattery("energy.now", { label: `${name} - ${text("current energy")}`, shortLabel: "BAT Wh", group, icon: "battery", valueKind: "energy", resolve: s => ok(get(s)?.energyNowWh === null || get(s)?.energyNowWh === undefined ? null : get(s).energyNowWh * 3600) });
                addBattery("energy.full", { label: `${name} - ${text("full energy")}`, shortLabel: `BAT ${text("full")}`, group, icon: "battery", valueKind: "energy", resolve: s => ok(get(s)?.energyFullWh === null || get(s)?.energyFullWh === undefined ? null : get(s).energyFullWh * 3600) });
                addBattery("energy.design", { label: `${name} - ${text("design energy")}`, shortLabel: `BAT ${text("design")}`, group, icon: "battery", valueKind: "energy",
                    resolve: s => ok(get(s)?.energyFullDesignWh === null || get(s)?.energyFullDesignWh === undefined ? null : get(s).energyFullDesignWh * 3600) });
                addBattery("power", { label: `${name} - ${text("power")}`, shortLabel: "BAT W", group, icon: "power", valueKind: "power", resolve: s => ok(get(s)?.powerWatts ?? null) });
                addBattery("health", { label: `${name} - ${text("health")}`, shortLabel: `BAT ${text("health")}`, group, icon: "battery", valueKind: "percent", resolve: s => ok(get(s)?.healthPercent ?? null) });
                addBattery("cycles", { label: `${name} - ${text("cycles")}`, shortLabel: `BAT ${text("cycles")}`, group, icon: "battery", valueKind: "number", resolve: s => ok(get(s)?.cycleCount ?? null) });
                addBattery("remaining", { label: `${name} - ${text("estimated time")}`, shortLabel: `BAT ${text("time")}`, group, icon: "battery", valueKind: "duration", resolve: s => { const b = get(s); return ok(b?.timeToEmptySeconds ?? b?.timeToFullSeconds ?? null); } });
                addBattery("voltage", { label: `${name} - ${text("voltage")}`, shortLabel: "BAT V", group, icon: "battery", valueKind: "voltage", resolve: s => ok(get(s)?.voltageVolts ?? null) });
                addBattery("current", { label: `${name} - ${text("current")}`, shortLabel: "BAT A", group, icon: "battery", valueKind: "current", resolve: s => ok(get(s)?.currentAmps ?? null) });
            }
            for (const reading of snapshot.hardware.sensors) {
                const sensor = reading.sensor, id = sensor.id, sensorLabel = i18n.sensorLabel(sensor.label);
                add({ id: sensorMetricId(id), label: `${i18n.group(sensor.group)} · ${sensorLabel}`, shortLabel: sensorLabel,
                    group: text("Sensors"), icon: sensorIcon(sensor), valueKind: sensorValueKind(sensor),
                    resolve: s => { const current = s.hardware.sensors.find(item => item.sensor.id === id); return current ? { value: current.status === "ok" ? current.value : null, status: current.status, alarm: current.alarm } : unavailable(); } });
            }
            this.definitions.clear();
            for (const definition of defs)
                this.definitions.set(definition.id, definition);
        }
        get(id) { return this.definitions.get(id) ?? null; }
        getAll() { return Array.from(this.definitions.values()); }
        has(id) { return this.definitions.has(id); }
        migrationTarget(id) { return this.migrations.get(id) ?? id; }
    }
    CinnaMetrics.MetricRegistry = MetricRegistry;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    const severityRank = { normal: 0, attention: 1, warning: 2, critical: 3 };
    function finite(value) { return Number.isFinite(value); }
    function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
    function sortedHigh(a, b, c) {
        const values = [a, b, c].filter(finite).sort((x, y) => x - y);
        return [values[0] ?? 70, values[1] ?? 85, values[2] ?? 90];
    }
    function sortedLow(a, b, c) {
        const values = [a, b, c].filter(finite).sort((x, y) => y - x);
        return [values[0] ?? 20, values[1] ?? 10, values[2] ?? 5];
    }
    function defaultAlertOptions() {
        return {
            levelsEnabled: true, spikesEnabled: true, popupColors: true, pulseStyle: "subtle", customThresholds: false,
            refreshIntervalSeconds: 5,
            cpuAttention: 70, cpuWarning: 85, cpuCritical: 90, cpuSpike: 25,
            ramAttention: 75, ramWarning: 85, ramCritical: 95, ramSpike: 12,
            storageAttention: 80, storageWarning: 90, storageCritical: 95, storageSpike: 10,
            temperatureAttention: 75, temperatureWarning: 85, temperatureCritical: 95, temperatureSpike: 10,
            batteryAttention: 20, batteryWarning: 10, batteryCritical: 5
        };
    }
    CinnaMetrics.defaultAlertOptions = defaultAlertOptions;
    function temperatureReadingForMetric(snapshot, metricId, options) {
        if (metricId === "temperature.selected")
            return CinnaMetrics.pickPrimaryTemperature(snapshot.hardware.sensors, options.temperatureSensor);
        if (metricId === "temperature.cpu.primary")
            return CinnaMetrics.pickPrimaryTemperature(snapshot.hardware.sensors, "auto");
        if (metricId.startsWith("sensor:")) {
            const sensorId = metricId.slice("sensor:".length);
            return snapshot.hardware.sensors.find(reading => reading.sensor.id === sensorId && reading.sensor.kind === "temperature") ?? null;
        }
        return null;
    }
    /** Whether the metric shows a value kept from an earlier sample instead of a new reading. */
    function reusedValue(snapshot, metricId, reading) {
        if (metricId.startsWith("gpu."))
            return snapshot.gpu?.reused === true;
        if (metricId === "temperature.cpu.average")
            return snapshot.hardware.sensors.some(item => item.reused === true && CinnaMetrics.cpuTemperatureScore(item.sensor) >= 0);
        return reading?.reused === true;
    }
    function cpuTemperatureLimits(snapshot) {
        const readings = snapshot.hardware.sensors.filter(reading => reading.sensor.kind === "temperature"
            && reading.status === "ok" && reading.value !== null && CinnaMetrics.cpuTemperatureScore(reading.sensor) >= 0);
        const maxes = readings.map(reading => reading.sensor.max).filter((value) => value !== undefined && finite(value));
        const criticals = readings.map(reading => reading.sensor.critical).filter((value) => value !== undefined && finite(value));
        return { max: maxes.length ? Math.min(...maxes) : null, critical: criticals.length ? Math.min(...criticals) : null };
    }
    function automaticTemperaturePolicy(snapshot, metricId, options, spikeThreshold) {
        const reading = temperatureReadingForMetric(snapshot, metricId, options);
        const limits = metricId === "temperature.cpu.average" ? cpuTemperatureLimits(snapshot)
            : { max: reading?.sensor.max ?? null, critical: reading?.sensor.critical ?? null };
        const max = limits.max, critical = limits.critical;
        let attention = 75, warning = 85, criticalLevel = 95;
        if (max !== null && critical !== null && critical > max) {
            const gap = critical - max;
            attention = Math.max(0, max - Math.min(10, Math.max(5, gap / 2)));
            warning = max;
            criticalLevel = max + gap / 2;
        }
        else if (critical !== null && critical > 0) {
            attention = critical * 0.75;
            warning = critical * 0.85;
            criticalLevel = critical * 0.95;
        }
        else if (max !== null && max > 0) {
            attention = Math.max(0, max - 10);
            warning = max;
            criticalLevel = max + 10;
        }
        const [a, w, c] = sortedHigh(attention, warning, criticalLevel);
        return { direction: "high", attention: a, warning: w, critical: c, hysteresis: 3, spikeThreshold };
    }
    function policyFor(snapshot, definition, options, alerts) {
        const id = definition.id;
        const thresholds = alerts.customThresholds ? alerts : defaultAlertOptions();
        if (id === "cpu.total.usage" || /^cpu\.core\..+\.usage$/.test(id)) {
            const [attention, warning, critical] = sortedHigh(thresholds.cpuAttention, thresholds.cpuWarning, thresholds.cpuCritical);
            return { direction: "high", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 3,
                spikeThreshold: Math.max(1, thresholds.cpuSpike) };
        }
        if (id === "memory.used.percent") {
            const [attention, warning, critical] = sortedHigh(thresholds.ramAttention, thresholds.ramWarning, thresholds.ramCritical);
            return { direction: "high", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 3,
                spikeThreshold: Math.max(1, thresholds.ramSpike) };
        }
        if (id === "storage.root.used.percent" || /^storage\.mount\..+\.usage$/.test(id)) {
            // Read-only and image filesystems (an install pendrive's iso9660, a squashfs
            // or a ro snapshot) are always "100% used" by design: not a full disk.
            const mount = id === "storage.root.used.percent" ? snapshot.storage?.root
                : (snapshot.storage?.mounts ?? []).find(item => CinnaMetrics.metricIdForStorageMount(item.path, "usage") === id);
            if (mount && (mount.readOnly === true || /^(?:iso9660|udf|squashfs|erofs|cramfs)$/i.test(mount.fsType ?? "")))
                return null;
            const [attention, warning, critical] = sortedHigh(thresholds.storageAttention, thresholds.storageWarning, thresholds.storageCritical);
            return { direction: "high", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 2,
                spikeThreshold: Math.max(1, thresholds.storageSpike) };
        }
        if (/^battery\..+\.capacity$/.test(id)) {
            // A low charge is only a problem while the battery is draining. Plugged in
            // (Charging/Full/Not charging) the same 8% is expected and recovering.
            const battery = (snapshot.battery?.batteries ?? []).find(item => CinnaMetrics.metricIdForBattery(item.id, "capacity") === id);
            if (battery && !/^(?:discharging|unknown)$/i.test(battery.status))
                return null;
            const [attention, warning, critical] = sortedLow(thresholds.batteryAttention, thresholds.batteryWarning, thresholds.batteryCritical);
            return { direction: "low", attention: clamp(attention, 0, 100), warning: clamp(warning, 0, 100), critical: clamp(critical, 0, 100), hysteresis: 2,
                spikeThreshold: null };
        }
        if (definition.valueKind === "temperature") {
            if (!alerts.customThresholds)
                return automaticTemperaturePolicy(snapshot, id, options, Math.max(1, thresholds.temperatureSpike));
            const [attention, warning, critical] = sortedHigh(thresholds.temperatureAttention, thresholds.temperatureWarning, thresholds.temperatureCritical);
            return { direction: "high", attention, warning, critical, hysteresis: 3, spikeThreshold: Math.max(1, thresholds.temperatureSpike) };
        }
        // High GPU utilization, network/disk throughput, clocks and IOPS are often
        // desirable workloads, not health problems. They intentionally have no
        // default severity policy. Hardware alarm bits still become critical below.
        return null;
    }
    function nominalSeverity(value, policy) {
        if (policy.direction === "high") {
            if (value >= policy.critical)
                return "critical";
            if (value >= policy.warning)
                return "warning";
            if (value >= policy.attention)
                return "attention";
        }
        else {
            if (value <= policy.critical)
                return "critical";
            if (value <= policy.warning)
                return "warning";
            if (value <= policy.attention)
                return "attention";
        }
        return "normal";
    }
    function exitedPreviousSeverity(value, policy, previous) {
        if (previous === "normal")
            return true;
        const threshold = previous === "critical" ? policy.critical : previous === "warning" ? policy.warning : policy.attention;
        return policy.direction === "high" ? value < threshold - policy.hysteresis : value > threshold + policy.hysteresis;
    }
    function severityWithHysteresis(value, policy, previous) {
        const next = nominalSeverity(value, policy);
        if (severityRank[next] >= severityRank[previous] || previous === "normal")
            return next;
        return exitedPreviousSeverity(value, policy, previous) ? next : previous;
    }
    /** Stateful alert logic is deliberately independent of St/Cinnamon actors.
     * It compares only consecutive real samples, applies hysteresis, suppresses
     * spikes after long gaps/suspend, and rate-limits the pulse per metric. */
    class AlertEvaluator {
        constructor() {
            this.history = new Map();
            this.severities = new Map();
            this.lastSpike = new Map();
        }
        evaluate(snapshot, registry, options, alerts, advanceHistory) {
            const result = new Map();
            const active = new Set();
            const maxGap = Math.max(3, Math.min(30, Math.max(1, alerts.refreshIntervalSeconds) * 2.5 + 1));
            for (const definition of registry.getAll()) {
                const policy = policyFor(snapshot, definition, options, alerts);
                const sensorLike = definition.id.startsWith("sensor:");
                if (!policy && !sensorLike)
                    continue;
                const sample = definition.resolve(snapshot, options);
                if (sample.status !== "ok" || typeof sample.value !== "number" || !Number.isFinite(sample.value))
                    continue;
                active.add(definition.id);
                // "Selected" and "primary" can move to another sensor: that is not a rise.
                const reading = temperatureReadingForMetric(snapshot, definition.id, options);
                const source = definition.id.startsWith("temperature.") ? reading?.sensor.id ?? null : null;
                const last = this.history.get(definition.id), previous = last?.source === source ? last : undefined;
                const oldSeverity = this.severities.get(definition.id) ?? "normal";
                let severity = "normal";
                if (alerts.levelsEnabled && policy)
                    severity = severityWithHysteresis(sample.value, policy, oldSeverity);
                if (sample.alarm)
                    severity = "critical";
                let spike = false;
                if (advanceHistory && alerts.spikesEnabled && previous && snapshot.timestamp > previous.timestamp
                    && snapshot.timestamp - previous.timestamp <= maxGap) {
                    const alarmTransition = Boolean(sample.alarm && !previous.alarm);
                    let abrupt = false;
                    if (policy?.spikeThreshold !== null && policy?.spikeThreshold !== undefined) {
                        const delta = policy.direction === "high" ? sample.value - previous.value : previous.value - sample.value;
                        abrupt = delta >= policy.spikeThreshold;
                    }
                    const lastSpike = this.lastSpike.get(definition.id) ?? -Infinity;
                    const cooldown = Math.max(10, Math.max(1, alerts.refreshIntervalSeconds) * 2);
                    // A genuinely abrupt transition INTO a sustained level must be visible
                    // before the level color settles. This includes the first transition
                    // into critical; once already critical, additional red pulses are
                    // suppressed to avoid repetitive visual noise.
                    const enteringCritical = severity === "critical" && oldSeverity !== "critical";
                    if ((alarmTransition || abrupt) && (severity !== "critical" || enteringCritical)
                        && snapshot.timestamp - lastSpike >= cooldown) {
                        spike = true;
                        this.lastSpike.set(definition.id, snapshot.timestamp);
                    }
                }
                result.set(definition.id, { severity, spike });
                // Severity is presentation state and should follow threshold-setting
                // changes immediately. Raw-value history advances only on real samples,
                // so changing preferences can never manufacture a spike.
                this.severities.set(definition.id, severity);
                // A reused reading keeps its original time, or everything that happened
                // since then would look like a jump within one interval.
                if (advanceHistory && !(previous && reusedValue(snapshot, definition.id, reading)))
                    this.history.set(definition.id, { value: sample.value, timestamp: snapshot.timestamp, alarm: Boolean(sample.alarm), source });
            }
            if (advanceHistory) {
                for (const id of Array.from(this.history.keys()))
                    if (!active.has(id))
                        this.history.delete(id);
                for (const id of Array.from(this.severities.keys()))
                    if (!active.has(id))
                        this.severities.delete(id);
                for (const id of Array.from(this.lastSpike.keys()))
                    if (!active.has(id))
                        this.lastSpike.delete(id);
            }
            return result;
        }
        reset() { this.history.clear(); this.severities.clear(); this.lastSpike.clear(); }
    }
    CinnaMetrics.AlertEvaluator = AlertEvaluator;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    const IconSt = imports.gi.St;
    const IconGio = imports.gi.Gio;
    /** One theme listener per applet, cached resolution and cached GIcons. No polling. */
    class IconService {
        constructor(path, onThemeChanged) {
            this.path = path;
            this.choices = new Map();
            this.gicons = new Map();
            this.failed = new Set();
            this.applied = new WeakMap();
            this.cache = null;
            this.theme = null;
            this.themeSignal = 0;
            this.generation = 0;
            this.disposed = false;
            try {
                this.cache = IconSt.TextureCache.get_default();
                this.theme = typeof this.cache.get_icon_theme === "function" ? this.cache.get_icon_theme() : null;
                this.themeSignal = this.cache.connect("icon-theme-changed", () => {
                    if (this.disposed)
                        return;
                    this.generation++;
                    this.choices.clear();
                    this.gicons.clear();
                    this.failed.clear();
                    this.theme = typeof this.cache.get_icon_theme === "function" ? this.cache.get_icon_theme() : null;
                    onThemeChanged();
                });
            }
            catch (_) {
                // Older/partial APIs still support bundled SVGs or the readable text fallback.
                this.theme = null;
            }
        }
        resolve(kind, options) {
            const key = JSON.stringify([kind, options.iconSource, options.iconFallback, options.systemNames[kind] ?? ""]);
            const cached = this.choices.get(key);
            if (cached)
                return cached;
            const choice = CinnaMetrics.chooseIcon(kind, options, this.path, name => {
                try {
                    return Boolean(this.theme && this.theme.lookup_icon(name, 16, 0));
                }
                catch (_) {
                    return false;
                }
            }, () => true); // The bundled SVGs ship with the applet.
            this.choices.set(key, choice);
            return choice;
        }
        create() {
            return new IconSt.Icon({ style_class: "system-status-icon cinnametrics-symbolic-icon",
                icon_type: IconSt.IconType.SYMBOLIC, icon_size: 16, reactive: false, can_focus: false });
        }
        /** Reconfigures existing actors. Returns false when the text fallback is needed. */
        apply(actor, kind, options, size, visible) {
            if (this.disposed)
                return false;
            if (!visible) {
                if (actor.visible)
                    actor.hide();
                return false;
            }
            const choice = this.resolve(kind, options);
            if (choice.type === "text") {
                if (actor.visible)
                    actor.hide();
                return false;
            }
            const identity = choice.type === "theme" ? `theme:${choice.name}` : `file:${choice.path}`;
            if (this.failed.has(identity)) {
                if (actor.visible)
                    actor.hide();
                return false;
            }
            const signature = `${this.generation}:${identity}:${size}`;
            if (signature !== this.applied.get(actor)) {
                try {
                    let gicon = this.gicons.get(identity);
                    if (!gicon) {
                        gicon = choice.type === "theme" ? new IconGio.ThemedIcon({ name: choice.name })
                            : new IconGio.FileIcon({ file: IconGio.File.new_for_path(choice.path) });
                        this.gicons.set(identity, gicon);
                    }
                    actor.set_gicon(gicon);
                    actor.set_icon_type(IconSt.IconType.SYMBOLIC);
                    actor.set_icon_size(size);
                    this.applied.set(actor, signature);
                }
                catch (_) {
                    // A decorative icon must never interrupt CPU/RAM/network presentation.
                    // Retry only after a theme/source change, not on every metrics tick.
                    this.failed.add(identity);
                    if (actor.visible)
                        actor.hide();
                    return false;
                }
            }
            if (!actor.visible)
                actor.show();
            return true;
        }
        dispose() {
            if (this.disposed)
                return;
            this.disposed = true;
            if (this.cache && this.themeSignal)
                this.cache.disconnect(this.themeSignal);
            this.themeSignal = 0;
            this.cache = null;
            this.theme = null;
            this.choices.clear();
            this.gicons.clear();
            this.failed.clear();
        }
    }
    CinnaMetrics.IconService = IconService;
})(CinnaMetrics || (CinnaMetrics = {}));
var CinnaMetrics;
(function (CinnaMetrics) {
    function valid(value) { return value !== null && value !== undefined && Number.isFinite(value); }
    function formatRoundedDecimal(value, decimals) {
        const places = Math.max(0, Math.min(3, Math.round(decimals) || 0));
        const text = places ? value.toFixed(places) : String(Math.round(value) || 0);
        return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
    }
    function formatPercentPrecision(value, decimals = 0) {
        if (!valid(value))
            return "--%";
        return `${formatRoundedDecimal(value, decimals)}%`;
    }
    CinnaMetrics.formatPercentPrecision = formatPercentPrecision;
    function formatPercent(value) { return formatPercentPrecision(value, 0); }
    CinnaMetrics.formatPercent = formatPercent;
    function formatRate(bytes, unit = "bytes", decimals) {
        if (!valid(bytes) || bytes < 0)
            return "--";
        const base = unit === "bits" ? 1000 : 1024;
        const units = unit === "bits" ? ["bit/s", "kbit/s", "Mbit/s", "Gbit/s", "Tbit/s"] : ["B/s", "KiB/s", "MiB/s", "GiB/s", "TiB/s"];
        let value = bytes * (unit === "bits" ? 8 : 1), i = 0;
        const places = () => decimals ?? (i === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2);
        while (i < units.length - 1 && (value >= base || Number(value.toFixed(places())) >= base)) {
            value /= base;
            i++;
        }
        return `${value.toFixed(places())} ${units[i]}`;
    }
    CinnaMetrics.formatRate = formatRate;
    function formatBytes(bytes, decimals) {
        if (!valid(bytes) || bytes < 0)
            return "--";
        const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
        let value = bytes, i = 0;
        const places = () => decimals ?? (i >= 3 ? (value >= 100 ? 0 : value >= 10 ? 1 : 2) : 0);
        while (i < units.length - 1 && (value >= 1024 || Number(value.toFixed(places())) >= 1024)) {
            value /= 1024;
            i++;
        }
        return `${value.toFixed(places())} ${units[i]}`;
    }
    CinnaMetrics.formatBytes = formatBytes;
    function formatTemperature(value, unit = "celsius", decimals = 0) {
        const suffix = unit === "fahrenheit" ? "\u00b0F" : "\u00b0C";
        return `${valid(value) ? formatRoundedDecimal(unit === "fahrenheit" ? value * 9 / 5 + 32 : value, decimals) : "--"} ${suffix}`;
    }
    CinnaMetrics.formatTemperature = formatTemperature;
    function formatFrequency(mhz, decimals) {
        if (!valid(mhz) || mhz < 0)
            return "--";
        if (Number(mhz.toFixed(decimals ?? 0)) < 1000)
            return `${mhz.toFixed(decimals ?? 0)} MHz`;
        const ghz = mhz / 1000;
        return `${ghz.toFixed(decimals ?? (Number(ghz.toFixed(2)) < 10 ? 2 : 1))} GHz`;
    }
    CinnaMetrics.formatFrequency = formatFrequency;
    function formatPower(watts, decimals) {
        if (!valid(watts))
            return "--";
        return `${formatRoundedDecimal(watts, decimals ?? (Math.abs(watts) >= 100 ? 0 : 1))} W`;
    }
    CinnaMetrics.formatPower = formatPower;
    function formatVoltage(volts, decimals = 2) { return valid(volts) ? `${formatRoundedDecimal(volts, decimals)} V` : "--"; }
    CinnaMetrics.formatVoltage = formatVoltage;
    function formatCurrent(amps, decimals = 2) { return valid(amps) ? `${formatRoundedDecimal(amps, decimals)} A` : "--"; }
    CinnaMetrics.formatCurrent = formatCurrent;
    function formatEnergy(joules, decimals = 1) {
        if (!valid(joules) || joules < 0)
            return "--";
        if (joules >= 3600)
            return `${(joules / 3600).toFixed(decimals)} Wh`;
        if (Number(joules.toFixed(decimals)) >= 1000)
            return `${(joules / 1000).toFixed(decimals)} kJ`;
        return `${joules.toFixed(decimals)} J`;
    }
    CinnaMetrics.formatEnergy = formatEnergy;
    function formatDuration(seconds) {
        if (!valid(seconds) || seconds < 0)
            return "--";
        const whole = Math.round(seconds), days = Math.floor(whole / 86400), hours = Math.floor((whole % 86400) / 3600), minutes = Math.floor((whole % 3600) / 60);
        if (days)
            return `${days}d ${hours}h`;
        if (hours)
            return `${hours}h ${minutes}m`;
        if (minutes)
            return `${minutes}m`;
        return `${whole}s`;
    }
    CinnaMetrics.formatDuration = formatDuration;
    function formatSensorValue(reading, i18n, options, decimals = 0) {
        if (reading.status !== "ok" || reading.value === null)
            return i18n.status(reading.status === "ok" ? "unavailable" : reading.status);
        const unit = reading.sensor.unit;
        const value = unit === "celsius" ? formatTemperature(reading.value, options.temperatureUnit, decimals)
            : unit === "rpm" ? `${Math.round(reading.value)} RPM`
                : unit === "volts" ? formatVoltage(reading.value)
                    : unit === "amps" ? formatCurrent(reading.value)
                        : unit === "watts" ? formatPower(reading.value)
                            : unit === "joules" ? formatEnergy(reading.value)
                                : unit === "percent" ? formatPercentPrecision(reading.value, decimals)
                                    : formatFrequency(reading.value);
        return reading.alarm ? `${value} !` : value;
    }
    CinnaMetrics.formatSensorValue = formatSensorValue;
    function panelReadings(snapshot, options) {
        const segments = [];
        if (options.showCpu)
            segments.push({ kind: "cpu", prefix: "CPU", value: formatPercent(snapshot.cpu?.percent) });
        if (options.showMemory) {
            const m = snapshot.memory;
            const value = options.memoryFormat === "used" ? formatBytes(m?.usedBytes) : options.memoryFormat === "used-total"
                ? `${formatBytes(m?.usedBytes)}/${formatBytes(m?.totalBytes)}` : formatPercent(m?.percent);
            segments.push({ kind: "memory", prefix: "RAM", value });
        }
        if (options.showTemperature) {
            if (options.temperatureSensor === "auto") {
                const average = CinnaMetrics.cpuAverageTemperature(snapshot.hardware.sensors);
                if (average !== null)
                    segments.push({ kind: "temperature", prefix: "TEMP",
                        value: formatTemperature(average, options.temperatureUnit, 0)
                            + (CinnaMetrics.cpuAverageTemperatureAlarm(snapshot.hardware.sensors) ? " !" : "") });
            }
            else {
                const reading = CinnaMetrics.pickPrimaryTemperature(snapshot.hardware.sensors, options.temperatureSensor);
                segments.push({ kind: "temperature", prefix: "TEMP",
                    value: formatTemperature(reading?.status === "ok" ? reading.value : null, options.temperatureUnit, 0)
                        + (reading?.alarm && reading.status === "ok" ? " !" : "") });
            }
        }
        if (options.showNetwork)
            segments.push({ kind: "download", prefix: "\u2193", value: formatRate(snapshot.network?.rxBytesPerSecond, options.rateUnit) }, { kind: "upload", prefix: "\u2191", value: formatRate(snapshot.network?.txBytesPerSecond, options.rateUnit) });
        return segments;
    }
    CinnaMetrics.panelReadings = panelReadings;
    function formatPanel(snapshot, options) {
        const spacing = Math.min(6, Math.max(1, Math.round(options.panelSpacing) || 2));
        return panelReadings(snapshot, options).map(item => `${item.prefix} ${item.value}`).join(" ".repeat(spacing)) || "CinnaMetrics";
    }
    CinnaMetrics.formatPanel = formatPanel;
    function formatFixedBytes(bytes, unit, decimals = 0) {
        if (!valid(bytes) || bytes < 0)
            return "--";
        const divisor = unit === "gib" ? 1024 ** 3 : 1024 ** 2;
        return `${(bytes / divisor).toFixed(Math.max(0, Math.min(3, decimals)))} ${unit === "gib" ? "GiB" : "MiB"}`;
    }
    CinnaMetrics.formatFixedBytes = formatFixedBytes;
    function formatFixedDecimalBytes(bytes, unit, decimals = 0) {
        if (!valid(bytes) || bytes < 0)
            return "--";
        const divisor = unit === "gb" ? 1000 ** 3 : 1000 ** 2;
        return `${(bytes / divisor).toFixed(Math.max(0, Math.min(3, decimals)))} ${unit === "gb" ? "GB" : "MB"}`;
    }
    CinnaMetrics.formatFixedDecimalBytes = formatFixedDecimalBytes;
    function precisionProfileDecimals(profile) {
        return profile === "high" ? 2 : profile === "standard" ? 1 : 0;
    }
    CinnaMetrics.precisionProfileDecimals = precisionProfileDecimals;
    function inheritedMetricPrecision(definition, config, options) {
        if (config.precision >= 0)
            return Math.max(0, Math.min(3, Math.round(config.precision)));
        const quick = config.format === 1 || config.format === 5 || definition.valueKind === "percent" || definition.valueKind === "temperature";
        if (quick)
            return precisionProfileDecimals(options.precisionProfile);
        if (definition.valueKind === "frequency" || definition.valueKind === "bytes")
            return 2;
        if (definition.valueKind === "power" || definition.valueKind === "energy" || definition.valueKind === "latency")
            return 1;
        if (definition.valueKind === "voltage" || definition.valueKind === "current")
            return 2;
        if (definition.valueKind === "number" && /^cpu\.load\./.test(definition.id))
            return 2;
        return 0;
    }
    CinnaMetrics.inheritedMetricPrecision = inheritedMetricPrecision;
    function formatMetricSample(definition, sample, config, options, i18n) {
        const decimals = inheritedMetricPrecision(definition, config, options);
        if (sample.status !== "ok" || sample.value === null) {
            if (definition.valueKind === "temperature" && (sample.status === "unavailable" || sample.status === "ok"))
                return formatTemperature(null, options.temperatureUnit, decimals);
            return i18n.status(sample.status === "ok" ? "unavailable" : sample.status);
        }
        if (typeof sample.value === "string")
            return sample.value;
        const value = sample.value;
        const format = CinnaMetrics.compatibleMetricFormats(definition.valueKind).includes(config.format) ? config.format : 0;
        if (definition.zeroMeansIdle && value === 0)
            return i18n.text("idle");
        let result;
        const explicitDecimals = config.precision >= 0 ? decimals : undefined;
        if (format === 1)
            result = `${value.toFixed(decimals)}%`;
        else if (format === 2)
            result = formatBytes(value, explicitDecimals);
        else if (format === 3)
            result = formatFixedBytes(value, "gib", decimals);
        else if (format === 4)
            result = formatFixedBytes(value, "mib", decimals);
        else if (format === 5)
            result = formatTemperature(value, options.temperatureUnit, decimals);
        else if (format === 6)
            result = formatRate(value, options.rateUnit, explicitDecimals);
        else if (format === 7)
            result = value.toFixed(decimals);
        else if (format === 8)
            result = formatFixedDecimalBytes(value, "gb", decimals);
        else if (format === 9)
            result = formatFixedDecimalBytes(value, "mb", decimals);
        else if (definition.valueKind === "percent")
            result = decimals ? `${value.toFixed(decimals)}%` : formatPercent(value);
        else if (definition.valueKind === "bytes")
            result = formatBytes(value, explicitDecimals);
        else if (definition.valueKind === "temperature")
            result = formatTemperature(value, options.temperatureUnit, decimals);
        else if (definition.valueKind === "rate")
            result = formatRate(value, options.rateUnit, explicitDecimals);
        else if (definition.valueKind === "rpm")
            result = `${Math.round(value)} RPM`;
        else if (definition.valueKind === "iops")
            result = `${value.toFixed(decimals)} IOPS`;
        // Inherited precision is adaptive: 0 decimals in MHz, 2 (or 1 above 10 GHz) in GHz.
        else if (definition.valueKind === "frequency")
            result = formatFrequency(value, explicitDecimals);
        else if (definition.valueKind === "power")
            result = formatPower(value, decimals);
        else if (definition.valueKind === "voltage")
            result = formatVoltage(value, decimals);
        else if (definition.valueKind === "current")
            result = formatCurrent(value, decimals);
        else if (definition.valueKind === "energy")
            result = formatEnergy(value, Math.max(1, decimals));
        else if (definition.valueKind === "duration")
            result = formatDuration(value);
        else if (definition.valueKind === "dbm")
            result = `${value.toFixed(decimals)} dBm`;
        else if (definition.valueKind === "mbps")
            result = `${value.toFixed(decimals)} Mbps`;
        else if (definition.valueKind === "latency")
            result = `${value.toFixed(decimals)} ms`;
        else
            result = value.toFixed(decimals);
        return sample.alarm ? `${result} !` : result;
    }
    CinnaMetrics.formatMetricSample = formatMetricSample;
    /** Compact presentation used only on narrow vertical panels. The full value
     * remains available through accessibility and the tooltip. This never changes
     * the underlying metric precision; it only abbreviates unit names. */
    function compactVerticalMetricValue(value, kind) {
        const trimmed = value.trim();
        const alarm = trimmed.endsWith(" !");
        let core = alarm ? trimmed.slice(0, -2).trim() : trimmed;
        if (!core || /^--/.test(core))
            return trimmed;
        if (kind === "temperature")
            core = core.replace(/\s*°[CF]$/u, "°");
        else if (kind === "bytes")
            core = core
                .replace(/\s+(?:KiB|KB)$/u, "K").replace(/\s+(?:MiB|MB)$/u, "M")
                .replace(/\s+(?:GiB|GB)$/u, "G").replace(/\s+(?:TiB|TB)$/u, "T").replace(/\s+(?:PiB|PB)$/u, "P");
        else if (kind === "rate")
            core = core
                .replace(/\s+KiB\/s$/u, "K/s").replace(/\s+MiB\/s$/u, "M/s").replace(/\s+GiB\/s$/u, "G/s").replace(/\s+TiB\/s$/u, "T/s")
                .replace(/\s+B\/s$/u, "B/s").replace(/\s+kbit\/s$/u, "kb/s").replace(/\s+Mbit\/s$/u, "Mb/s")
                .replace(/\s+Gbit\/s$/u, "Gb/s").replace(/\s+Tbit\/s$/u, "Tb/s").replace(/\s+bit\/s$/u, "b/s");
        // Rates are the widest vertical values ("12.1K/s" is 39px, wider than a 32px
        // panel). The download/upload arrow already says "per second": drop "/s" and
        // keep at most three digits ("12K", "1.6K", "382K").
        if (kind === "rate")
            core = compactVerticalRate(core);
        else if (kind === "frequency")
            core = core.replace(/\s+GHz$/u, "G").replace(/\s+MHz$/u, "M");
        else if (kind === "rpm")
            core = core.replace(/\s+RPM$/u, "r");
        else if (kind === "iops")
            core = core.replace(/\s+IOPS$/u, "i");
        else if (kind === "mbps")
            core = core.replace(/\s+Mbps$/u, "M");
        else if (kind === "dbm")
            core = core.replace(/\s+dBm$/u, "dBm");
        else if (["power", "voltage", "current", "energy", "latency"].includes(kind ?? ""))
            core = core.replace(/\s+(?=(?:W|V|A|Wh|kJ|J|ms)$)/u, "");
        else if (kind === "text" && core.length > 8)
            core = `${core.slice(0, 7)}…`;
        return alarm ? `${core} !` : core;
    }
    CinnaMetrics.compactVerticalMetricValue = compactVerticalMetricValue;
    function compactVerticalRate(core) {
        const match = /^(\d+(?:\.\d+)?)([A-Za-z]+)\/s$/u.exec(core);
        if (!match)
            return core;
        const value = Number(match[1]);
        if (!Number.isFinite(value))
            return core;
        const digits = value >= 9.95 || /^b$/i.test(match[2]) ? String(Math.round(value)) : value.toFixed(1);
        return `${digits}${match[2]}`;
    }
    function compactVerticalMetricLabel(value) {
        const clean = value.replace(/\s+/g, " ").trim();
        return clean.length <= 6 ? clean : `${clean.slice(0, 5)}…`;
    }
    CinnaMetrics.compactVerticalMetricLabel = compactVerticalMetricLabel;
    function dynamicPanelReadings(snapshot, options, layout, registry, i18n) {
        const result = [];
        for (const config of CinnaMetrics.normalizePanelLayout(layout)) {
            if (!config.enabled)
                continue;
            const definition = registry.get(config.metric);
            const prefix = config.label || definition?.shortLabel || i18n.tr("Missing sensor");
            if (!definition) {
                result.push({ config, definition: null, prefix, value: i18n.text("unavailable"), icon: "hardware" });
                continue;
            }
            result.push({ config, definition, prefix, value: formatMetricSample(definition, definition.resolve(snapshot, options), config, options, i18n),
                icon: definition.icon });
        }
        return result;
    }
    CinnaMetrics.dynamicPanelReadings = dynamicPanelReadings;
    /**
     * Readings that would look identical in the panel: same icon and same kind of
     * value (e.g. GPU activity and GPU memory activity, both "gpu" icon + "%").
     * Only rows that inherit the label mode are returned; an explicit choice wins.
     * RAM "53%" next to RAM "3.95 GiB" is not ambiguous: the units differ.
     */
    function ambiguousPanelReadings(readings, iconVisible) {
        const groups = new Map();
        readings.forEach((reading, index) => {
            if (!iconVisible[index] || !reading.definition)
                return;
            const key = `${reading.icon}|${reading.definition.valueKind}`;
            const members = groups.get(key) ?? [];
            members.push(index);
            groups.set(key, members);
        });
        const result = new Set();
        for (const members of groups.values()) {
            if (members.length < 2)
                continue;
            // Identical prefixes (duplicated rows) would not become distinguishable.
            if (new Set(members.map(index => readings[index].prefix)).size < 2)
                continue;
            for (const index of members)
                if (readings[index].config.labelMode === 0)
                    result.add(index);
        }
        return result;
    }
    CinnaMetrics.ambiguousPanelReadings = ambiguousPanelReadings;
    function compactTooltipLabel(value) {
        const clean = value.replace(/\s+/g, " ").trim();
        return clean.length <= 48 ? clean : `${clean.slice(0, 47).replace(/\s+$/, "")}…`;
    }
    function defaultTooltipLabel(config, definition, i18n) {
        if (config.label.trim())
            return compactTooltipLabel(config.label);
        const common = {
            "cpu.total.usage": "CPU",
            "cpu.frequency.average": i18n.tr("CPU frequency"),
            "temperature.selected": i18n.tr("Temperature"),
            "temperature.cpu.primary": i18n.tr("CPU temperature"),
            "temperature.cpu.average": i18n.tr("Average CPU temperature"),
            "memory.used.percent": "RAM",
            "memory.used.bytes": i18n.tr("RAM used"),
            "memory.available.bytes": i18n.tr("RAM available"),
            "memory.total.bytes": i18n.tr("RAM total"),
            "memory.used-total": "RAM",
            "network.selected.download": i18n.text("download"),
            "network.selected.upload": i18n.text("upload"),
            "network.selected.received": i18n.text("received"),
            "network.selected.sent": i18n.text("sent"),
            "network.selected.speed": i18n.text("linkSpeed"),
            "network.selected.signal": i18n.text("signal"),
            "storage.root.used.percent": i18n.tr("Storage /"),
            "storage.root.used.bytes": i18n.tr("Storage / used"),
            "storage.root.free.bytes": i18n.tr("Storage / free"),
            "storage.root.total.bytes": i18n.tr("Storage / total")
        };
        return compactTooltipLabel(common[config.metric] || definition.shortLabel || definition.label);
    }
    function tooltipMetricRows(snapshot, options, layout, registry, i18n) {
        const provisional = [];
        for (const config of CinnaMetrics.normalizePanelLayout(layout)) {
            if (!config.enabled)
                continue;
            const definition = registry.get(config.metric);
            if (!definition)
                continue;
            const sample = definition.resolve(snapshot, options);
            // A tooltip is a compact summary, not an error inventory. Permanently or
            // temporarily unavailable values stay out instead of becoming misleading
            // label-only/N/D rows. Fault/disabled/invalid states remain visible.
            if (sample.status === "unavailable" || (sample.status === "ok" && sample.value === null))
                continue;
            provisional.push({ config, definition, label: defaultTooltipLabel(config, definition, i18n),
                value: formatMetricSample(definition, sample, config, options, i18n) });
        }
        const counts = new Map();
        for (const row of provisional)
            counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
        const expanded = provisional.map(row => counts.get(row.label) > 1 && !row.config.label.trim()
            ? { ...row, label: compactTooltipLabel(row.definition.label) } : row);
        const seen = new Map();
        return expanded.map(row => {
            const index = (seen.get(row.label) ?? 0) + 1;
            seen.set(row.label, index);
            return index === 1 ? row : { ...row, label: compactTooltipLabel(`${row.label} #${index}`) };
        });
    }
    function tooltipInterface(snapshot) {
        const selected = snapshot.network?.selected ?? [];
        if (!selected.length)
            return null;
        if (selected.length <= 2)
            return selected.join(" + ");
        return `${selected.slice(0, 2).join(" + ")} +${selected.length - 2}`;
    }
    /** Stable, capability-aware hover summary. It mirrors the metrics the user
     * actually enabled in the panel and uses their exact format/precision. */
    function formatTooltipSummary(snapshot, options, layout, registry, i18n, summary) {
        const rows = tooltipMetricRows(snapshot, options, layout, registry, i18n);
        const maxRows = Math.max(3, Math.min(12, Math.round(summary.maxMetricRows ?? 8)));
        const lines = [`CinnaMetrics v${summary.version}`];
        if (rows.length) {
            for (const row of rows.slice(0, maxRows))
                lines.push(`${row.label}: ${row.value}`);
            const hidden = rows.length - maxRows;
            if (hidden > 0)
                lines.push(i18n.plural("… +%d panel metric", "… +%d panel metrics", hidden));
        }
        else
            lines.push(i18n.tr("No active metric currently has a reading"));
        const footer = [];
        const iface = tooltipInterface(snapshot);
        if (iface)
            footer.push(`${i18n.text("interface")}: ${iface}`);
        const seconds = Math.max(1, Math.round(summary.refreshInterval) || 1);
        footer.push(i18n.format("Refresh: %d s", seconds));
        lines.push(footer.join(" · "));
        return lines.join("\n");
    }
    CinnaMetrics.formatTooltipSummary = formatTooltipSummary;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    const SEVERITY_CLASSES = ["cinnametrics-alert-attention", "cinnametrics-alert-warning", "cinnametrics-alert-critical"];
    function applyAlertSeverity(actor, state) {
        const severity = state?.severity ?? "normal";
        // Removing and re-adding the current class would restyle the actor every sample.
        for (const name of SEVERITY_CLASSES)
            if (name !== `cinnametrics-alert-${severity}`)
                actor.remove_style_class_name(name);
        if (severity !== "normal")
            actor.add_style_class_name(`cinnametrics-alert-${severity}`);
    }
    CinnaMetrics.applyAlertSeverity = applyAlertSeverity;
    /** Non-color cue for the most severe level; hwmon alarm values may already end in "!". */
    /**
     * Panel and popup show severity by color, and critical is also bold, so a
     * trailing "!" (hardware alarm marker from the formatter) is redundant there.
     * Hardware alarms always become critical. The plain-text tooltip keeps "!".
     */
    function withoutAlarmMarker(text) {
        return text.replace(/\s+!\s*$/u, "");
    }
    CinnaMetrics.withoutAlarmMarker = withoutAlarmMarker;
    /** Spoken severity for screen readers, appended to accessible names. */
    function alertSeverityText(state, i18n) {
        const severity = state?.severity ?? "normal";
        return severity === "attention" ? i18n.text("alertAttention") : severity === "warning" ? i18n.text("alertWarning")
            : severity === "critical" ? i18n.text("alertCritical") : "";
    }
    CinnaMetrics.alertSeverityText = alertSeverityText;
    /** true when the theme's inherited text color is dark, i.e. the background is light. */
    function themeTextIsDark(actor) {
        try {
            if (!actor || typeof actor.get_stage !== "function" || !actor.get_stage())
                return null;
            const color = actor.get_theme_node().get_foreground_color();
            const channel = (value) => {
                const c = value / 255;
                return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
            };
            const luminance = 0.2126 * channel(color.red) + 0.7152 * channel(color.green) + 0.0722 * channel(color.blue);
            return luminance < 0.4;
        }
        catch (_) {
            return null;
        }
    }
    CinnaMetrics.themeTextIsDark = themeTextIsDark;
    /** Toggles .cinnametrics-on-light so alert colors keep their contrast on light themes. */
    function syncLightBackgroundClass(actor) {
        const dark = themeTextIsDark(actor);
        if (dark === null)
            return;
        if (dark)
            actor.add_style_class_name("cinnametrics-on-light");
        else
            actor.remove_style_class_name("cinnametrics-on-light");
    }
    CinnaMetrics.syncLightBackgroundClass = syncLightBackgroundClass;
    function applyAlertSpike(actor, active) {
        if (active)
            actor.add_style_class_name("cinnametrics-alert-spike");
        else
            actor.remove_style_class_name("cinnametrics-alert-spike");
    }
    CinnaMetrics.applyAlertSpike = applyAlertSpike;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    const PanelSt = imports.gi.St;
    const PanelClutter = imports.gi.Clutter;
    const PanelMainloop = imports.mainloop;
    const PanelGLib = imports.gi.GLib;
    /**
     * Sliding-window maximum of a value label's natural width. Reserving it keeps
     * the applet from changing width on every sample ("5.74 KiB/s" -> "12.0 KiB/s"),
     * while a reading that stays narrower for a whole window lets the cell shrink.
     */
    class WidthReserve {
        constructor(windowSize = 12) {
            this.windowSize = windowSize;
            this.samples = [];
        }
        push(width) {
            if (Number.isFinite(width) && width > 0) {
                this.samples.push(Math.ceil(width));
                if (this.samples.length > this.windowSize)
                    this.samples.shift();
            }
            return this.current();
        }
        current() { return this.samples.length ? Math.max(...this.samples) : 0; }
        reset() { this.samples.length = 0; }
    }
    CinnaMetrics.WidthReserve = WidthReserve;
    function isVerticalPanelOrientation(orientation) {
        return orientation === PanelSt.Side.LEFT || orientation === PanelSt.Side.RIGHT;
    }
    CinnaMetrics.isVerticalPanelOrientation = isVerticalPanelOrientation;
    /** Dynamic layout: topology changes only when the user changes panel-layout. */
    class PanelView {
        constructor(icons, registry, i18n, orientation = PanelSt.Side.TOP) {
            this.icons = icons;
            this.registry = registry;
            this.i18n = i18n;
            this.fixedWidths = false;
            /** Panel thickness in px (width of a vertical panel); 0 = unknown. */
            this.thickness = 0;
            this.cells = [];
            this.layoutSignature = "";
            this.lastSpacing = -1;
            this.disposed = false;
            this.vertical = false;
            this.vertical = isVerticalPanelOrientation(orientation);
            this.actor = new PanelSt.BoxLayout({ style_class: "cinnametrics-panel", reactive: false, vertical: this.vertical,
                x_align: PanelClutter.ActorAlign.CENTER });
            if (this.vertical)
                this.actor.add_style_class_name("cinnametrics-panel-vertical");
            this.placeholder = new PanelSt.Label({ text: "CinnaMetrics ...", style_class: "applet-label",
                x_align: PanelClutter.ActorAlign.CENTER, y_align: PanelClutter.ActorAlign.CENTER, reactive: false });
            this.actor.add(this.placeholder, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
        }
        /** Vertical panels: values wider than the panel shrink their font to fit. */
        setPanelThickness(pixels) {
            const value = Number.isFinite(pixels) && pixels > 0 ? Math.round(pixels) : 0;
            if (value === this.thickness)
                return;
            this.thickness = value;
            for (const cell of this.cells)
                cell.lastText = "";
        }
        fitVertical(cell) {
            if (typeof cell.label.get_preferred_width !== "function")
                return;
            // Never set an empty inline style: St logs a CSS parser CRITICAL for "".
            if (cell.fitStyle) {
                cell.label.set_style(null);
                cell.fitStyle = null;
            }
            if (!this.vertical || this.thickness <= 0)
                return;
            const available = this.thickness - 4;
            const natural = Number(cell.label.get_preferred_width(-1)?.[1]);
            if (!Number.isFinite(natural) || natural <= available || available <= 0)
                return;
            // The vertical value is 0.85em; scale it down, but never below 0.6em.
            const size = Math.max(0.6, 0.85 * available / natural);
            cell.fitStyle = `font-size: ${size.toFixed(2)}em;`;
            cell.label.set_style(cell.fitStyle);
        }
        setOrientation(orientation) {
            if (this.disposed)
                return;
            const vertical = isVerticalPanelOrientation(orientation);
            if (vertical === this.vertical)
                return;
            this.vertical = vertical;
            this.actor.set_vertical(vertical);
            if (vertical)
                this.actor.add_style_class_name("cinnametrics-panel-vertical");
            else
                this.actor.remove_style_class_name("cinnametrics-panel-vertical");
            for (const cell of this.cells) {
                cell.box.set_vertical(vertical);
                if (vertical)
                    cell.box.add_style_class_name("cinnametrics-panel-metric-vertical");
                else
                    cell.box.remove_style_class_name("cinnametrics-panel-metric-vertical");
                cell.lastText = ""; // vertical values/labels are deliberately compacted
                this.releaseWidth(cell);
                if (cell.fitStyle) {
                    cell.label.set_style(null);
                    cell.fitStyle = null;
                }
            }
            this.lastSpacing = -1;
        }
        rebuild(layout) {
            const keep = new Map(this.cells.map(cell => [cell.config.uid, cell]));
            const next = [];
            for (const config of layout) {
                if (!config.enabled)
                    continue;
                let cell = keep.get(config.uid);
                if (cell) {
                    keep.delete(config.uid);
                    // A different metric/format in the same row must not inherit the old width.
                    if (cell.config.metric !== config.metric || cell.config.format !== config.format || cell.config.labelMode !== config.labelMode)
                        this.releaseWidth(cell);
                    cell.config = config;
                }
                else {
                    const box = new PanelSt.BoxLayout({ style_class: "cinnametrics-panel-metric", reactive: false, vertical: this.vertical,
                        x_align: PanelClutter.ActorAlign.CENTER });
                    if (this.vertical)
                        box.add_style_class_name("cinnametrics-panel-metric-vertical");
                    const icon = this.icons.create();
                    icon.x_align = PanelClutter.ActorAlign.CENTER;
                    const label = new PanelSt.Label({ text: "", style_class: "applet-label cinnametrics-panel-value",
                        x_align: PanelClutter.ActorAlign.CENTER, y_align: PanelClutter.ActorAlign.CENTER, reactive: false });
                    label.clutter_text.ellipsize = 0;
                    // Values hug their icon; the reserved slack goes after the value
                    // (before the next metric), never between icon and number.
                    if (PanelClutter.ActorAlign.START !== undefined)
                        label.clutter_text.x_align = PanelClutter.ActorAlign.START;
                    box.add(icon, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
                    box.add(label, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
                    this.actor.add(box, { x_align: PanelSt.Align.MIDDLE, x_fill: false, y_align: PanelSt.Align.MIDDLE, y_fill: false });
                    cell = { box, icon, label, config, lastText: "", currentAlert: { severity: "normal", spike: false },
                        pulseSource: null, lastPulseTimestamp: null, width: new WidthReserve(), fitStyle: null };
                }
                next.push(cell);
            }
            for (const cell of keep.values()) {
                if (cell.pulseSource !== null)
                    PanelMainloop.source_remove(cell.pulseSource);
                cell.box.destroy();
            }
            // Index zero is the empty-layout placeholder. Reorder existing actors, not metrics.
            next.forEach((cell, index) => this.actor.set_child_at_index(cell.box, index + 1));
            this.cells = next;
        }
        /** Horizontal panels only: vertical cells are stacked and already compact. */
        reserveWidth(cell) {
            if (this.vertical || !this.fixedWidths || typeof cell.label.get_preferred_width !== "function")
                return;
            // Measure the text's own width (Clutter includes margins in the preferred
            // size, so drop the previous slack first or the cell could never shrink).
            this.clearForcedWidth(cell);
            const natural = Number(cell.label.get_preferred_width(-1)?.[1]);
            const reserved = cell.width.push(natural);
            // The slack is a right MARGIN, outside the label's box: the spike pill and
            // any background hug the text, and the label's own min/natural sizes stay
            // untouched (forcing them made ClutterBoxLayout log CRITICALs).
            const slack = Number.isFinite(natural) && reserved > natural ? Math.round(reserved - natural) : 0;
            if (slack > 0)
                cell.label.margin_right = slack;
        }
        clearForcedWidth(cell) {
            if (cell.label.min_width_set)
                cell.label.min_width_set = false;
            if (cell.label.natural_width_set)
                cell.label.natural_width_set = false;
            if (cell.label.margin_right)
                cell.label.margin_right = 0;
        }
        releaseWidth(cell) {
            cell.width.reset();
            this.clearForcedWidth(cell);
        }
        metricAppearance(config, appearance) {
            if (config.icon === 1)
                return { ...appearance, iconSource: "applet" };
            if (config.icon === 2)
                return { ...appearance, iconSource: "system" };
            return appearance;
        }
        updateAlertVisual(cell, state, snapshotTimestamp, alerts) {
            cell.currentAlert = state ?? { severity: "normal", spike: false };
            // Sustained severity belongs to the metric as a whole; a sudden-rise
            // pulse briefly takes priority on BOTH icon and value (red + bold, no
            // background). While it runs they carry only the spike class; afterwards
            // the sustained attention/warning/critical class is restored, so a
            // 55% -> 78% RAM jump flashes red before settling to amber.
            const pulse = (on) => {
                for (const actor of [cell.icon, cell.label]) {
                    CinnaMetrics.applyAlertSeverity(actor, on ? null : cell.currentAlert);
                    CinnaMetrics.applyAlertSpike(actor, on);
                }
            };
            if (cell.pulseSource !== null) {
                // A re-render of the same snapshot (settings/orientation/theme) must not
                // restart or visually mask a pulse already in progress. Refresh the icon
                // severity above, but keep sustained severity off the value until timeout.
                if (state?.spike && cell.lastPulseTimestamp === snapshotTimestamp) {
                    pulse(true);
                    return;
                }
                PanelMainloop.source_remove(cell.pulseSource);
                cell.pulseSource = null;
            }
            if (state?.spike && cell.lastPulseTimestamp !== snapshotTimestamp) {
                cell.lastPulseTimestamp = snapshotTimestamp;
                // Do not rely on CSS source-order to decide whether spike red or the
                // sustained level wins: make the states mutually exclusive on the value.
                pulse(true);
                const duration = alerts.pulseStyle === "normal" ? 1000 : 700;
                cell.pulseSource = PanelMainloop.timeout_add(duration, () => {
                    cell.pulseSource = null;
                    if (this.disposed)
                        return PanelGLib.SOURCE_REMOVE;
                    pulse(false);
                    return PanelGLib.SOURCE_REMOVE;
                });
                return;
            }
            pulse(false);
        }
        update(snapshot, options, appearance, layoutInput, automaticSize = 16, alertStates = new Map(), alerts = CinnaMetrics.defaultAlertOptions()) {
            if (this.disposed)
                return;
            const layout = CinnaMetrics.normalizePanelLayout(layoutInput);
            const signature = JSON.stringify(layout);
            if (signature !== this.layoutSignature) {
                this.layoutSignature = signature;
                this.rebuild(layout);
            }
            const fixedWidths = appearance.fixedWidths === true;
            if (fixedWidths !== this.fixedWidths) {
                // Off: drop every reservation so gaps are equal again. On: re-measure from now.
                this.fixedWidths = fixedWidths;
                for (const cell of this.cells) {
                    this.releaseWidth(cell);
                    cell.lastText = "";
                }
            }
            const spacing = Math.max(1, Math.min(6, Math.round(options.panelSpacing) || 2));
            if (spacing !== this.lastSpacing) {
                // Horizontal panels have room for wider gaps. Vertical panels trade a
                // little vertical breathing room for the ability to fit more metrics.
                this.actor.set_style(`spacing: ${spacing * (this.vertical ? 2 : 4)}px;`);
                this.lastSpacing = spacing;
            }
            CinnaMetrics.syncLightBackgroundClass(this.actor);
            const readings = CinnaMetrics.dynamicPanelReadings(snapshot, options, layout, this.registry, this.i18n);
            const accessible = [];
            // Explicit per-item choices beat global defaults, including global text/none.
            const iconVisibility = readings.map(reading => reading.config.icon === 1 || reading.config.icon === 2 ||
                (reading.config.icon === 0 && appearance.panelStyle !== "text" && appearance.iconSource !== "none"));
            const ambiguous = CinnaMetrics.ambiguousPanelReadings(readings, iconVisibility);
            // Icon sizes are logical pixels; themes pad .system-status-icon 1px on each side.
            const scale = Math.max(1, global.ui_scale || 1);
            const available = this.thickness > 0 ? this.thickness / scale - (this.vertical ? 2 : 0) : Infinity;
            const iconSize = CinnaMetrics.effectiveIconSize(appearance.iconSize, automaticSize, available);
            for (let index = 0; index < this.cells.length; index++) {
                const cell = this.cells[index];
                const reading = readings[index];
                if (!reading) {
                    cell.box.hide();
                    continue;
                }
                const cfg = reading.config;
                const iconVisible = iconVisibility[index];
                const hasIcon = this.icons.apply(cell.icon, reading.icon, this.metricAppearance(reading.config, appearance), iconSize, iconVisible);
                const mode = cfg.labelMode;
                const showLabel = mode === 1 || (mode === 0 && (appearance.panelStyle !== "icons" || !hasIcon || ambiguous.has(index)));
                let text;
                if (this.vertical) {
                    const value = CinnaMetrics.compactVerticalMetricValue(CinnaMetrics.withoutAlarmMarker(reading.value), reading.definition?.valueKind ?? null);
                    // Keep vertical panels narrow: icons already identify the metric. When
                    // labels are explicitly requested (or needed as icon fallback), put a
                    // short label above the value instead of expanding the panel width.
                    const prefix = CinnaMetrics.compactVerticalMetricLabel(cfg.label || reading.prefix);
                    text = showLabel ? `${prefix}\n${value}` : value;
                }
                else
                    text = showLabel ? `${reading.prefix} ${CinnaMetrics.withoutAlarmMarker(reading.value)}` : CinnaMetrics.withoutAlarmMarker(reading.value);
                const alertState = reading.definition ? alertStates.get(reading.definition.id) : null;
                if (cell.lastText !== text) {
                    cell.label.set_text(text);
                    cell.lastText = text;
                    if (this.vertical)
                        this.fitVertical(cell);
                    else
                        this.reserveWidth(cell);
                }
                // Accessibility and the hover summary always keep the unabridged value.
                const severityText = CinnaMetrics.alertSeverityText(alertState, this.i18n);
                cell.box.accessible_name = `${reading.prefix} ${reading.value}${severityText ? ` (${severityText})` : ""}`;
                accessible.push(cell.box.accessible_name);
                this.updateAlertVisual(cell, alertState, snapshot.timestamp, alerts);
                if (!cell.box.visible)
                    cell.box.show();
            }
            const shown = readings.length > 0;
            this.placeholder.visible = !shown;
            if (!shown && this.placeholder.get_text() !== "CinnaMetrics")
                this.placeholder.set_text("CinnaMetrics");
            this.actor.accessible_name = accessible.join("  ") || "CinnaMetrics";
        }
        destroy() {
            if (this.disposed)
                return;
            this.disposed = true;
            for (const cell of this.cells)
                if (cell.pulseSource !== null)
                    PanelMainloop.source_remove(cell.pulseSource);
            this.actor.destroy();
            this.cells = [];
        }
    }
    CinnaMetrics.PanelView = PanelView;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
var CinnaMetrics;
(function (CinnaMetrics) {
    CinnaMetrics.DEFAULT_POPUP_INTERACTION = { clickToggle: true, showStatus: true, showHint: true, compact: true, rememberGroups: false };
    const AppletUi = imports.ui.applet;
    const Popup = imports.ui.popupMenu;
    const St = imports.gi.St;
    const Pango = imports.gi.Pango;
    /** Persistent actors. Sampling is explicitly forbidden from changing topology. */
    class MetricsMenu {
        constructor(owner, orientation, i18n, options, onRescan, icons, appearance = CinnaMetrics.DEFAULT_APPEARANCE, onTogglePanelMetric, onConfigure) {
            this.i18n = i18n;
            this.icons = icons;
            this.onTogglePanelMetric = onTogglePanelMetric;
            this.rows = new Map();
            this.groups = new Map();
            this.headers = new Map();
            this.iconActors = new Map();
            /** Icons of titles and groups, which sit in a PopupBaseMenuItem column. */
            this.columnIcons = new Set();
            this.iconsVisible = true;
            this.pinned = new Set();
            this.interaction = CinnaMetrics.DEFAULT_POPUP_INTERACTION;
            this.snapshot = null;
            this.alertStates = new Map();
            this.alertPopupColors = true;
            this.disposed = false;
            /** Groups the user left expanded. Closing the popup itself does not count as collapsing. */
            this.expandedGroups = new Set();
            this.appearance = appearance;
            this.options = options;
            this.menu = new AppletUi.AppletPopupMenu(owner, orientation);
            this.menu.actor.add_style_class_name("cinnametrics-menu");
            this.manager = new Popup.PopupMenuManager(owner);
            this.manager.addMenu(this.menu);
            this.content = new Popup.PopupMenuSection();
            this.content.box.add_style_class_name("cinnametrics-popup-content");
            const scroll = new St.ScrollView({ x_fill: true, y_fill: true, style_class: "vfade cinnametrics-scroll" });
            scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
            scroll.set_overlay_scrollbars(true);
            scroll.set_clip_to_allocation(true);
            const scrollbar = scroll.get_vscroll_bar();
            scrollbar.connect("scroll-start", () => { this.menu.passEvents = true; });
            scrollbar.connect("scroll-stop", () => { this.menu.passEvents = false; });
            scroll.add_actor(this.content.actor);
            // Keep native menu signals and navigation while allowing the whole content to shrink.
            this.content.actor = scroll;
            scroll._delegate = this.content;
            this.menu.addMenuItem(this.content);
            const setMaxHeight = this.menu.setMaxHeight.bind(this.menu);
            this.menu.setMaxHeight = () => {
                setMaxHeight();
                const scale = Math.max(1, global.ui_scale || 1);
                const theme = this.menu.actor.get_theme_node();
                const available = Math.floor(this.menu.box.get_theme_node().adjust_for_height(theme.adjust_for_height(theme.get_max_height())) / scale);
                let footerLogical = 68;
                try {
                    if (typeof this.footer.actor.get_preferred_height === "function") {
                        const [, natural] = this.footer.actor.get_preferred_height(-1);
                        if (Number.isFinite(natural) && natural > 0)
                            footerLogical = Math.ceil(natural / scale);
                    }
                }
                catch (_) { /* mock actors without get_preferred_height */ }
                // Keep the monitoring area discreet and proportional to the display resolution
                // while keeping the bottom action bar fixed and always unclipped.
                const maxFit = Math.max(120, available - footerLogical - 8);
                const preferredTotal = Math.round(Math.min(680, Math.max(360, available * 0.62)));
                const scrollMax = Math.max(120, Math.min(maxFit, preferredTotal - footerLogical));
                scroll.set_style(`max-height: ${scrollMax}px;`);
            };
            this.hintItem = new Popup.PopupMenuItem("", { reactive: false });
            this.hintItem.actor.add_style_class_name("cinnametrics-hint");
            this.hintItem.label.add_style_class_name("cinnametrics-hint-label");
            this.flexLabel(this.hintItem.label, true);
            this.content.addMenuItem(this.hintItem);
            const cpu = this.section("processor");
            this.row(cpu, "cpu", "CPU", "--", false, "cpu", "cpu.total.usage");
            this.row(cpu, "cpu-temp-average", this.i18n.tr("Temperature"), "--", false, "temperature", "temperature.cpu.average");
            const temperatures = this.group(cpu, "temperatures", this.i18n.tr("More CPU temperatures"), "temperature");
            this.row(temperatures, "cpu-temp-selected", this.i18n.tr("Selected temperature"), "--", false, "temperature", "temperature.selected");
            this.row(temperatures, "cpu-temp-primary", this.i18n.tr("Primary CPU"), "--", false, "temperature", "temperature.cpu.primary");
            this.cpuDetails = this.group(cpu, "cpu-details", this.i18n.tr("More CPU readings"), "cpu");
            this.row(this.cpuDetails, "cpu-frequency", this.i18n.tr("Average frequency (logical CPUs)"), "--", false, "cpu", "cpu.frequency.average");
            this.row(this.cpuDetails, "cpu-package-power", this.i18n.tr("Package power"), "--", false, "power", "cpu.power.package");
            this.row(this.cpuDetails, "cpu-load1", this.i18n.tr("Load 1 min"), "--", false, "cpu", "cpu.load.1");
            this.row(this.cpuDetails, "cpu-load5", this.i18n.tr("Load 5 min"), "--", false, "cpu", "cpu.load.5");
            this.row(this.cpuDetails, "cpu-load15", this.i18n.tr("Load 15 min"), "--", false, "cpu", "cpu.load.15");
            this.row(this.cpuDetails, "uptime", this.i18n.tr("Uptime"), "--", false, "hardware", "system.uptime");
            this.powerMenu = this.group(cpu, "power-domains", this.i18n.tr("Power domains"), "power");
            this.groups.get("power-domains").item.actor.visible = false;
            this.coreMenu = this.group(cpu, "cores", this.i18n.text("logical"));
            const mem = this.section("memory");
            this.row(mem, "ram", "RAM", "--", false, "memory", "memory.used.percent");
            this.row(mem, "ram-used", this.i18n.tr("Used RAM"), "--", false, "memory", "memory.used.bytes");
            const memoryDetails = this.group(mem, "memory-details", this.i18n.tr("More memory readings"), "memory");
            this.row(memoryDetails, "ram-total", this.i18n.tr("Total RAM"), "--", false, "memory", "memory.total.bytes");
            this.row(memoryDetails, "ram-combined", this.i18n.tr("Used / total"), "--", false, "memory", "memory.used-total");
            this.row(memoryDetails, "available", this.i18n.text("available"), "--", false, "memory", "memory.available.bytes");
            this.row(memoryDetails, "swap", this.i18n.text("swap"), "--", false, "memory", "swap.used.bytes");
            this.row(memoryDetails, "swap-total", this.i18n.tr("Swap total"), "--", false, "memory", "swap.total.bytes");
            const storage = this.section("storage");
            this.row(storage, "storage-usage", this.i18n.tr("Usage of /"), "--", false, "storage", "storage.root.used.percent");
            this.row(storage, "storage-free", this.i18n.tr("Free on /"), "--", false, "storage", "storage.root.free.bytes");
            const storageDetails = this.group(storage, "storage-details", this.i18n.text("storageDetails"), "storage");
            this.row(storageDetails, "storage-device", this.i18n.text("disk"), "--", false, "storage");
            this.row(storageDetails, "storage-filesystem", this.i18n.text("filesystem"), "--", false, "storage");
            this.row(storageDetails, "storage-used", this.i18n.text("used"), "--", false, "storage", "storage.root.used.bytes");
            this.row(storageDetails, "storage-total", this.i18n.text("total"), "--", false, "storage", "storage.root.total.bytes");
            this.row(storageDetails, "storage-read", this.i18n.text("read"), "--", false, "storage", "storage.root.read.rate");
            this.row(storageDetails, "storage-write", this.i18n.text("write"), "--", false, "storage", "storage.root.write.rate");
            this.row(storageDetails, "storage-read-iops", this.i18n.tr("Reads/s"), "--", false, "storage", "storage.root.read.iops");
            this.row(storageDetails, "storage-write-iops", this.i18n.tr("Writes/s"), "--", false, "storage", "storage.root.write.iops");
            this.row(storageDetails, "storage-activity", this.i18n.text("activity"), "--", false, "storage", "storage.root.utilization");
            this.row(storageDetails, "storage-read-latency", this.i18n.tr("Read latency"), "--", false, "storage", "storage.root.read.latency");
            this.row(storageDetails, "storage-write-latency", this.i18n.tr("Write latency"), "--", false, "storage", "storage.root.write.latency");
            this.storageMountMenu = this.group(storage, "storage-mounts", this.i18n.tr("Filesystems"), "storage");
            this.storageDeviceMenu = this.group(storage, "storage-devices", this.i18n.tr("Block devices"), "storage");
            const net = this.section("network");
            this.row(net, "interface", this.i18n.text("interface"));
            this.row(net, "rx", this.i18n.text("download"), "--", false, "download", "network.selected.download");
            this.row(net, "tx", this.i18n.text("upload"), "--", false, "upload", "network.selected.upload");
            this.networkMenu = this.group(net, "network-details", this.i18n.text("details"));
            this.row(this.networkMenu, "received", this.i18n.text("received"), "--", false, "download", "network.selected.received");
            this.row(this.networkMenu, "sent", this.i18n.text("sent"), "--", false, "upload", "network.selected.sent");
            this.row(this.networkMenu, "link-speed", this.i18n.text("linkSpeed"), "--", false, "network", "network.selected.speed");
            this.row(this.networkMenu, "wifi-signal", this.i18n.text("signal"), "--", false, "wifi", "network.selected.signal");
            this.gpuSection = this.section("gpu");
            this.gpuMenu = this.group(this.gpuSection, "gpu-devices", this.i18n.tr("Graphics devices"), "gpu");
            this.batterySection = this.section("battery");
            this.batteryMenu = this.group(this.batterySection, "battery-devices", this.i18n.tr("Batteries"), "battery");
            this.hardwareSection = this.group(this.section("hardware"), "hardware-devices", this.i18n.tr("Devices and sensors"), "hardware");
            this.emptyHardware = new Popup.PopupMenuItem(this.i18n.text("noSensors"), { reactive: false });
            this.hardwareSection.addMenuItem(this.emptyHardware);
            this.footer = new Popup.PopupMenuSection();
            this.footer.box.add_style_class_name("cinnametrics-popup-footer");
            this.footer.addMenuItem(new Popup.PopupSeparatorMenuItem());
            this.rescanItem = new Popup.PopupMenuItem(this.i18n.text("rescan"));
            // User action, but keep the popup open while the next sample rescans.
            this.rescanItem.activate = (event) => this.rescanItem.emit("activate", event, true);
            this.rescanItem.connect("activate", () => { if (!this.disposed)
                onRescan(); });
            this.footer.addMenuItem(this.rescanItem);
            this.attachIcon(this.rescanItem, "refresh");
            this.configureItem = new Popup.PopupMenuItem(this.i18n.tr("Organize panel..."));
            this.configureItem.connect("activate", () => { if (!this.disposed && onConfigure)
                onConfigure(); });
            this.footer.addMenuItem(this.configureItem);
            this.attachIcon(this.configureItem, "hardware");
            this.menu.addMenuItem(this.footer);
            this.setInteraction(CinnaMetrics.DEFAULT_POPUP_INTERACTION);
            this.openSignal = this.menu.connect("open-state-changed", (_menu, open) => {
                // No hardware reads, no removeAll(), no actor destruction. A dismissed
                // popup always returns to a compact collapsed state on the next open.
                if (!open) {
                    this.collapseSubmenus();
                    return;
                }
                if (!this.disposed)
                    CinnaMetrics.syncLightBackgroundClass(this.menu.actor);
                if (!this.disposed && this.snapshot)
                    this.updateValues(this.snapshot);
                if (!this.disposed && this.interaction.rememberGroups)
                    this.restoreGroups();
            });
        }
        flexLabel(label, wrap = false) {
            if (!label)
                return;
            try {
                const text = label.clutter_text;
                if (!text)
                    return;
                if (wrap) {
                    if (typeof text.set_line_wrap === "function")
                        text.set_line_wrap(true);
                    if (Pango?.WrapMode && typeof text.set_line_wrap_mode === "function")
                        text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
                }
                else {
                    if (typeof text.set_line_wrap === "function")
                        text.set_line_wrap(false);
                    if (Pango?.EllipsizeMode && typeof text.set_ellipsize === "function")
                        text.set_ellipsize(Pango.EllipsizeMode.END);
                }
            }
            catch (_) { /* Older Cinnamon themes/actors may not expose ClutterText helpers. */ }
        }
        section(title) {
            let separator = null;
            if (this.headers.size) {
                separator = new Popup.PopupSeparatorMenuItem();
                this.content.addMenuItem(separator);
            }
            const section = new Popup.PopupMenuSection();
            section._cinnametricsSeparator = separator;
            const heading = new Popup.PopupMenuItem(this.i18n.text(title), { reactive: false });
            heading.actor.add_style_class_name("cinnametrics-section-header");
            heading.label.add_style_class_name("cinnametrics-section-label");
            this.flexLabel(heading.label);
            section.addMenuItem(heading);
            this.headers.set(title, heading);
            this.attachIcon(heading, title === "processor" ? "cpu" : title === "memory" ? "memory" : title === "storage" ? "storage"
                : title === "network" ? "network" : title === "gpu" ? "gpu" : title === "battery" ? "battery" : "hardware");
            this.content.addMenuItem(section);
            return section;
        }
        group(parent, id, title, icon) {
            let existing = this.groups.get(id);
            // A device moved between "single" (directly in its section) and "several"
            // (inside the devices list). Only reconcile() calls this with a new parent,
            // and reconcile runs while the popup is closed.
            if (existing && existing.parent !== parent) {
                this.destroyGroup(id);
                existing = undefined;
            }
            if (existing) {
                if (existing.item.label.get_text() !== title)
                    existing.item.label.set_text(title);
                return existing.item.menu;
            }
            const item = new Popup.PopupSubMenuMenuItem(title);
            // One scroll owner: nested ScrollViews must not swallow wheel/touchpad events or reserve gutters.
            item.menu.actor.set_mouse_scrolling(false);
            item.menu.actor.set_policy(St.PolicyType.NEVER, St.PolicyType.NEVER);
            item.menu._needsScrollbar = () => false;
            item.label.add_style_class_name("cinnametrics-group-label");
            this.flexLabel(item.label);
            this.attachIcon(item, icon ?? (id === "cores" ? "cpu" : "network"));
            parent.addMenuItem(item);
            const openSignal = item.menu.connect("open-state-changed", (_menu, open) => {
                // Cinnamon turns the arrow by the animated height and never sets the final
                // angle: when the last frame lags, the arrow stays visibly tilted.
                const rtl = item.menu.actor.get_direction?.() === St.TextDirection.RTL;
                if (item._triangle)
                    item._triangle.rotation_angle_z = open ? (rtl ? -90 : 90) : 0;
                if (open && !this.disposed)
                    this.collapseCompetingSubmenus(id);
                if (open)
                    this.expandedGroups.add(id);
                else if (this.menu.isOpen)
                    this.expandedGroups.delete(id);
            });
            this.groups.set(id, { item, parent, openSignal });
            return item.menu;
        }
        /**
         * Global accordion for expandable popup lists. Opening a group closes every
         * other open branch, even when it belongs to another top-level section
         * (CPU -> Memory -> Storage, etc.). Ancestors of the newly opened group are
         * preserved so nested hardware/device menus can remain open together.
         */
        collapseCompetingSubmenus(openId) {
            const keep = new Set([openId]);
            let parent = this.groups.get(openId)?.parent;
            const visited = new Set();
            while (parent && !visited.has(parent)) {
                visited.add(parent);
                let ancestorId = null;
                for (const [id, group] of this.groups) {
                    if (group.item.menu === parent) {
                        ancestorId = id;
                        break;
                    }
                }
                if (ancestorId == null)
                    break;
                keep.add(ancestorId);
                parent = this.groups.get(ancestorId)?.parent;
            }
            const depth = (group) => {
                let value = 0;
                let current = group.parent;
                const seen = new Set();
                while (current && !seen.has(current)) {
                    seen.add(current);
                    let ancestor = null;
                    for (const candidate of this.groups.values()) {
                        if (candidate.item.menu === current) {
                            ancestor = candidate;
                            break;
                        }
                    }
                    if (!ancestor)
                        break;
                    value++;
                    current = ancestor.parent;
                }
                return value;
            };
            // Close children before parents. Native Cinnamon also closes descendants
            // with a parent, but doing it explicitly avoids stale grabs/animations and
            // makes the behavior deterministic across Cinnamon versions.
            const competing = Array.from(this.groups.entries())
                .filter(([id, group]) => !keep.has(id) && group.item.menu.isOpen)
                .sort((a, b) => depth(b[1]) - depth(a[1]));
            for (const [, group] of competing)
                if (group.item.menu.isOpen)
                    group.item.menu.close(false);
        }
        /** Parents were created before children, so map order opens ancestors first. */
        restoreGroups() {
            for (const [id, group] of this.groups) {
                if (!this.expandedGroups.has(id))
                    continue;
                if (group.item.actor.visible !== false && !group.item.menu.isOpen)
                    group.item.menu.open(false);
            }
        }
        collapseSubmenus() {
            if (this.disposed)
                return;
            for (const group of Array.from(this.groups.values()).reverse())
                if (group.item.menu.isOpen)
                    group.item.menu.close(false);
        }
        row(parent, id, title, value = "--", dynamic = false, icon, metricId) {
            if (this.rows.has(id))
                return;
            const interactive = Boolean(metricId && this.onTogglePanelMetric);
            const item = new Popup.PopupBaseMenuItem({ reactive: interactive, activate: interactive,
                hover: interactive, focusOnHover: interactive });
            item.actor.add_style_class_name("cinnametrics-metric-row");
            this.keepReadable(item.actor);
            // A single column contains the entire row. Separate PopupMenu columns used
            // to push the status button beyond the available allocation in some themes.
            const content = new St.BoxLayout({ style_class: "cinnametrics-row-content", reactive: false, x_expand: true });
            const kind = icon ?? (id === "cpu" || id.startsWith("core:") ? "cpu"
                : ["ram", "available", "swap"].includes(id) ? "memory"
                    : /(?:^|:)(rx|received)$/.test(id) ? "download"
                        : /(?:^|:)(tx|sent)$/.test(id) ? "upload" : "network");
            let glyph = undefined;
            if (this.icons) {
                glyph = this.icons.create();
                content.add(glyph, { y_align: St.Align.MIDDLE, y_fill: false });
                this.iconActors.set(glyph, kind);
                glyph.connect("destroy", () => this.iconActors.delete(glyph));
                this.icons.apply(glyph, kind, this.appearance, 16, this.appearance.popupIcons);
            }
            const name = new St.Label({ text: title, style_class: "cinnametrics-metric-label", reactive: false, x_expand: true });
            const val = new St.Label({ text: value, style_class: "cinnametrics-metric-value", reactive: false });
            this.flexLabel(name);
            content.add(name, { expand: true, x_fill: true, y_align: St.Align.MIDDLE });
            content.add(val, { y_align: St.Align.MIDDLE });
            // Read-only rows keep the column empty, so every value ends at the same edge.
            const pinLabel = this.onTogglePanelMetric
                ? new St.Label({ text: interactive ? "+" : "", style_class: "cinnametrics-selection", reactive: false }) : undefined;
            if (pinLabel)
                content.add(pinLabel, { y_align: St.Align.MIDDLE });
            item.addActor(content, { span: -1, expand: true, align: St.Align.START });
            if (interactive) {
                // Use Cinnamon's native activation path for pointer, touch and keyboard,
                // propagating keepMenu=true all the way through nested submenus.
                item.activate = (event) => {
                    if (this.disposed || !this.interaction.clickToggle)
                        return;
                    const type = event && typeof event.type === "function" ? event.type() : null;
                    const types = imports.gi.Clutter.EventType;
                    if (types && (type === types.BUTTON_PRESS || type === types.BUTTON_RELEASE) && typeof event?.get_button === "function" && event.get_button() !== 1)
                        return;
                    item.emit("activate", event, true);
                };
                item.connect("activate", () => {
                    if (!this.disposed && this.interaction.clickToggle)
                        this.onTogglePanelMetric(metricId);
                });
                // "+" is an affordance, not a status: reveal it on hover/keyboard focus only.
                item.connect("active-changed", () => {
                    const current = this.rows.get(id);
                    if (!this.disposed && current)
                        this.updateRowState(current);
                });
            }
            parent.addMenuItem(item);
            const row = { item, parent, name, value: val, icon: glyph, pinLabel, metricId, lastName: title, lastValue: value, dynamic };
            this.rows.set(id, row);
            this.updateRowState(row);
        }
        /** PopupBaseMenuItem reserves the column of a hidden child, a BoxLayout does not:
         * without this, titles would stay indented and the readings would not. */
        sizeIconColumn(icon) { icon.set_width(this.iconsVisible ? -1 : 0); }
        attachIcon(item, kind) {
            if (!this.icons)
                return;
            const icon = this.icons.create();
            // Position is tracked by PopupBaseMenuItem, not only by the actor tree.
            // span=0 keeps icon + label in one column and preserves right-aligned values.
            item.addActor(icon, { position: 0, span: 0, align: St.Align.START });
            this.iconActors.set(icon, kind);
            this.columnIcons.add(icon);
            icon.connect("destroy", () => { this.iconActors.delete(icon); this.columnIcons.delete(icon); });
            this.icons.apply(icon, kind, this.appearance, 16, this.appearance.popupIcons);
            this.sizeIconColumn(icon);
        }
        destroyGroup(id) {
            const group = this.groups.get(id);
            if (!group)
                return;
            const menu = group.item.menu;
            for (const [childId, child] of Array.from(this.groups.entries()))
                if (child.parent === menu)
                    this.destroyGroup(childId);
            for (const [rowId, row] of Array.from(this.rows.entries()))
                if (row.parent === menu)
                    this.rows.delete(rowId);
            try {
                if (menu.isOpen)
                    menu.close(false);
            }
            catch (_) { /* already closed */ }
            try {
                menu.disconnect(group.openSignal);
            }
            catch (_) { /* already disconnected */ }
            try {
                group.item.destroy();
            }
            catch (_) { /* already destroyed */ }
            this.groups.delete(id);
            this.expandedGroups.delete(id);
        }
        /** One device: show it directly in its section instead of "Devices > Device". */
        deviceParent(section, listId, count, activeGroups) {
            const list = this.groups.get(listId);
            const single = count === 1;
            // reconcile() applies visibility from activeGroups once topology is final.
            if (single)
                activeGroups.delete(listId);
            if (single && list.item.menu.isOpen)
                list.item.menu.close(false);
            return single ? section : list.item.menu;
        }
        pruneDynamicTopology(activeRows, activeGroups) {
            // Reconcile runs only while the top-level popup is closed. It is therefore
            // safe to destroy actors that belonged to hardware which disappeared.
            // This bounds memory during long sessions with VPN/USB/sensor churn.
            for (const [id, row] of Array.from(this.rows.entries())) {
                if (!row.dynamic || activeRows.has(id))
                    continue;
                try {
                    row.item.destroy();
                }
                catch (_) { /* native menu may already own teardown */ }
                this.rows.delete(id);
            }
            for (const [id, group] of Array.from(this.groups.entries())) {
                const dynamic = /^(?:net|mount|disk|gpu|battery|hw):/.test(id);
                if (!dynamic || activeGroups.has(id))
                    continue;
                try {
                    if (group.item.menu.isOpen)
                        group.item.menu.close(false);
                }
                catch (_) { /* already closed */ }
                try {
                    group.item.menu.disconnect(group.openSignal);
                }
                catch (_) { /* already disconnected */ }
                try {
                    group.item.destroy();
                }
                catch (_) { /* already destroyed */ }
                this.groups.delete(id);
            }
        }
        /** St marks actors that do not react as ":insensitive" and themes dim them.
         * A reading that cannot be clicked is still live information, not disabled. */
        keepReadable(actor) { actor.remove_style_pseudo_class("insensitive"); }
        updateRowState(row) {
            if (row.pinLabel)
                row.pinLabel.visible = this.interaction.showStatus;
            if (!row.metricId || !this.onTogglePanelMetric)
                return;
            const active = this.pinned.has(row.metricId);
            if (row.pinLabel) {
                row.pinLabel.set_text(active ? "\u2713" : "+");
                // Opacity (not visibility) keeps the column width, so values never shift.
                row.pinLabel.opacity = active || (row.item.active && this.interaction.clickToggle) ? 255 : 0;
            }
            row.item.actor.can_focus = this.interaction.clickToggle;
            row.item.actor.reactive = this.interaction.clickToggle;
            this.keepReadable(row.item.actor);
            const severityText = CinnaMetrics.alertSeverityText(this.alertPopupColors ? this.alertStates.get(row.metricId) : null, this.i18n);
            row.item.actor.accessible_name = `${row.lastName}: ${row.lastValue}${severityText ? ` (${severityText})` : ""}${this.interaction.clickToggle ? `. ${this.i18n.tr(active ? "In panel. Click to hide." : "Not in panel. Click to show.")}` : ""}`;
        }
        setInteraction(interaction) {
            if (this.disposed)
                return;
            this.interaction = { ...interaction };
            this.hintItem.label.set_text(this.i18n.tr("Click readings to show/hide them in the panel."));
            this.hintItem.actor.visible = interaction.showHint && interaction.clickToggle;
            this.menu.actor[interaction.compact ? "add_style_class_name" : "remove_style_class_name"]("cinnametrics-compact");
            for (const row of this.rows.values())
                this.updateRowState(row);
        }
        setPinnedMetrics(ids) {
            if (this.disposed)
                return;
            this.pinned = new Set(ids);
            for (const row of this.rows.values())
                this.updateRowState(row);
        }
        setAppearance(appearance) {
            if (this.disposed)
                return;
            this.appearance = appearance;
            let hasVisibleIcons = Boolean(this.icons && appearance.popupIcons);
            if (this.icons) {
                let anyApplied = false;
                for (const [actor, kind] of this.iconActors) {
                    if (this.icons.apply(actor, kind, appearance, 16, appearance.popupIcons))
                        anyApplied = true;
                }
                if (this.iconActors.size > 0)
                    hasVisibleIcons = anyApplied;
            }
            this.iconsVisible = hasVisibleIcons;
            for (const icon of this.columnIcons)
                this.sizeIconColumn(icon);
            this.menu.actor[hasVisibleIcons ? "remove_style_class_name" : "add_style_class_name"]("cinnametrics-no-icons");
        }
        gpuRuntimeText(gpu) {
            return gpu.runtimeStatus === "suspended" ? this.i18n.text("suspended") : this.i18n.text("awake");
        }
        set(id, title, value) {
            const row = this.rows.get(id);
            if (!row)
                return; // New hardware is materialized only before a user opens the popup.
            if (row.lastName !== title) {
                row.name.set_text(title);
                row.lastName = title;
            }
            const alert = row.metricId && this.alertPopupColors ? this.alertStates.get(row.metricId) : null;
            // With popup colors on, severity is the color (critical also bold): no "!".
            // With colors off, a hardware alarm keeps its "!" as the only cue.
            if (this.alertPopupColors)
                value = CinnaMetrics.withoutAlarmMarker(value);
            if (row.lastValue !== value) {
                row.value.set_text(value);
                row.lastValue = value;
            }
            const severityText = CinnaMetrics.alertSeverityText(alert, this.i18n);
            if (row.metricId && this.onTogglePanelMetric)
                this.updateRowState(row);
            else
                row.item.actor.accessible_name = `${title}: ${value}${severityText ? ` (${severityText})` : ""}`;
            // Popup alerts are static: the reading shares one sustained color, without pulsing.
            CinnaMetrics.applyAlertSeverity(row.name, alert);
            CinnaMetrics.applyAlertSeverity(row.value, alert);
            if (row.icon)
                CinnaMetrics.applyAlertSeverity(row.icon, alert);
        }
        receive(snapshot, options, alertStates = new Map(), alertPopupColors = true) {
            if (this.disposed)
                return;
            this.snapshot = snapshot;
            this.options = options;
            this.alertStates = alertStates;
            this.alertPopupColors = alertPopupColors;
            if (this.menu.isOpen)
                this.updateValues(snapshot);
        }
        toggle() {
            if (this.disposed)
                return;
            if (!this.menu.isOpen && this.snapshot) {
                this.reconcile(this.snapshot);
                this.updateValues(this.snapshot);
            }
            this.menu.toggle();
        }
        reconcile(snapshot) {
            // This method is called ONLY from the user's open action, never the timer.
            if (this.menu.isOpen)
                throw new Error("CinnaMetrics: topology change while popup is open");
            const activeRows = new Set();
            const activeGroups = new Set(["cores", "cpu-details", "network-details", "temperatures", "memory-details", "storage-details",
                "storage-mounts", "storage-devices", "gpu-devices", "battery-devices", "hardware-devices"]);
            for (const core of snapshot.cpu?.cores ?? []) {
                const usage = `core:${core.id}`, freq = `corefreq:${core.id}`;
                activeRows.add(usage);
                activeRows.add(freq);
                this.row(this.coreMenu, usage, core.label, "--%", true, "cpu", CinnaMetrics.metricIdForCpuCore(core.id));
                this.row(this.coreMenu, freq, `${core.label} · ${this.i18n.text("frequency")}`, "--", true, "cpu", CinnaMetrics.metricIdForCpuCoreFrequency(core.id));
            }
            if ((snapshot.powercap?.domains.length ?? 0) > 0)
                activeGroups.add("power-domains");
            for (const domain of snapshot.powercap?.domains ?? []) {
                for (const suffix of ["power", "energy"]) {
                    const id = `power:${domain.id}:${suffix}`;
                    activeRows.add(id);
                    const label = suffix === "power" ? `${domain.name} · ${this.i18n.text("power")}` : `${domain.name} · ${this.i18n.text("energy")}`;
                    this.row(this.powerMenu, id, label, "--", true, "power", CinnaMetrics.metricIdForPowerDomain(domain.id, suffix));
                }
            }
            for (const network of snapshot.network?.interfaces ?? []) {
                const groupId = `net:${network.name}`;
                activeGroups.add(groupId);
                const parent = this.group(this.networkMenu, groupId, network.name, network.wireless ? "wifi" : "network");
                const rows = [
                    ["rx", true], ["tx", true], ["received", true], ["sent", true],
                    ["speed", Boolean(network.speedCapable)], ["signal", Boolean(network.wireless)], ["quality", Boolean(network.wireless)], ["state", true]
                ];
                for (const [suffix, supported] of rows) {
                    if (!supported)
                        continue;
                    const id = `${groupId}:${suffix}`;
                    activeRows.add(id);
                    const metricSuffix = suffix === "rx" ? "download" : suffix === "tx" ? "upload" : suffix === "received" ? "received"
                        : suffix === "sent" ? "sent" : suffix === "speed" ? "speed" : suffix === "signal" ? "signal" : suffix === "quality" ? "quality" : null;
                    const icon = suffix === "rx" || suffix === "received" ? "download" : suffix === "tx" || suffix === "sent" ? "upload"
                        : suffix === "signal" || suffix === "quality" ? "wifi" : "network";
                    const qualityLabel = network.wirelessQualityEstimated ? this.i18n.tr("Wi-Fi quality (estimate)") : this.i18n.tr("Wi-Fi quality");
                    const label = suffix === "rx" ? this.i18n.text("download") : suffix === "tx" ? this.i18n.text("upload")
                        : suffix === "received" ? this.i18n.text("received") : suffix === "sent" ? this.i18n.text("sent")
                            : suffix === "speed" ? this.i18n.text("linkSpeed") : suffix === "signal" ? this.i18n.text("signal")
                                : suffix === "quality" ? qualityLabel : this.i18n.text("state");
                    this.row(parent, id, label, "--", true, icon, metricSuffix ? CinnaMetrics.metricIdForNetworkInterface(network.name, metricSuffix) : undefined);
                }
            }
            for (const mount of snapshot.storage?.mounts ?? []) {
                const groupId = `mount:${mount.path}`;
                activeGroups.add(groupId);
                const parent = this.group(this.storageMountMenu, groupId, mount.path, "storage");
                for (const suffix of ["usage", "used", "free", "total"]) {
                    const id = `${groupId}:${suffix}`;
                    activeRows.add(id);
                    const label = suffix === "usage" ? this.i18n.text("usage") : suffix === "used" ? this.i18n.text("used")
                        : suffix === "free" ? this.i18n.text("free") : this.i18n.text("total");
                    this.row(parent, id, label, "--", true, "storage", CinnaMetrics.metricIdForStorageMount(mount.path, suffix));
                }
            }
            for (const device of snapshot.storage?.devices ?? []) {
                // Not the kernel name: another disk can reuse sdX and would inherit these rows.
                const groupId = `disk:${device.stableId || device.name}`;
                activeGroups.add(groupId);
                const parent = this.group(this.storageDeviceMenu, groupId, CinnaMetrics.storageDeviceTitle(device, snapshot.storage, this.i18n), "storage");
                const rows = [
                    ["read.rate", true], ["write.rate", true], ["read.iops", true], ["write.iops", true],
                    ["utilization", true], ["read.latency", true], ["write.latency", true] // no value while idle
                ];
                for (const [suffix, supported] of rows) {
                    if (!supported)
                        continue;
                    const id = `${groupId}:${suffix}`;
                    activeRows.add(id);
                    const label = suffix === "read.rate" ? this.i18n.text("read") : suffix === "write.rate" ? this.i18n.text("write")
                        : suffix === "read.iops" ? this.i18n.tr("Read IOPS") : suffix === "write.iops" ? this.i18n.tr("Write IOPS")
                            : suffix === "utilization" ? this.i18n.text("activity") : suffix === "read.latency" ? this.i18n.tr("Read latency")
                                : this.i18n.tr("Write latency");
                    this.row(parent, id, label, "--", true, "storage", CinnaMetrics.metricIdForStorageDevice(device.stableId, suffix));
                }
            }
            const gpuVisible = (snapshot.gpu?.devices.length ?? 0) > 0;
            this.gpuSection.actor.visible = gpuVisible;
            if (this.gpuSection._cinnametricsSeparator)
                this.gpuSection._cinnametricsSeparator.actor.visible = gpuVisible;
            const gpuParent = this.deviceParent(this.gpuSection, "gpu-devices", snapshot.gpu?.devices.length ?? 0, activeGroups);
            for (const gpu of snapshot.gpu?.devices ?? []) {
                const groupId = `gpu:${gpu.id}`;
                activeGroups.add(groupId);
                const parent = this.group(gpuParent, groupId, gpu.name, "gpu");
                for (const [suffix, label, value] of [
                    ["driver", this.i18n.tr("Driver"), gpu.driver ?? "--"],
                    ["pci", "PCI", gpu.pciAddress ?? "--"],
                    ...(gpu.runtimeStatus ? [["runtime", this.i18n.tr("Power state"), this.gpuRuntimeText(gpu)]] : [])
                ]) {
                    const id = `${groupId}:${suffix}`;
                    activeRows.add(id);
                    this.row(parent, id, label, value, true, "gpu");
                }
                const memoryName = gpu.memoryKind === "gtt" ? "GTT" : gpu.memoryKind === "shared"
                    ? this.i18n.tr("Shared memory") : "VRAM";
                const caps = new Set(gpu.capabilities ?? [
                    ...(gpu.usagePercent !== null ? ["usage"] : []),
                    ...(gpu.memoryUsedBytes !== null ? ["memory.used"] : []), ...(gpu.memoryTotalBytes !== null ? ["memory.total"] : []),
                    ...(gpu.memoryUsagePercent !== null && gpu.memoryUsagePercent !== undefined ? ["memory.usage"] : []),
                    ...(gpu.sharedMemoryUsedBytes !== null && gpu.sharedMemoryUsedBytes !== undefined ? ["memory.shared.used"] : []),
                    ...(gpu.sharedMemoryTotalBytes !== null && gpu.sharedMemoryTotalBytes !== undefined ? ["memory.shared.total"] : []),
                    ...(gpu.coreClockMHz !== null ? ["clock.core"] : []),
                    ...(gpu.requestedCoreClockMHz !== null && gpu.requestedCoreClockMHz !== undefined ? ["clock.requested"] : []),
                    ...(gpu.memoryClockMHz !== null ? ["clock.memory"] : []),
                    ...(gpu.temperatureCelsius !== null ? ["temperature"] : []), ...(gpu.powerWatts !== null ? ["power"] : []),
                    ...(gpu.fanRpm !== null ? ["fan.rpm"] : []), ...(gpu.fanPercent !== null ? ["fan.percent"] : [])
                ]);
                const gpuRows = [
                    ["usage", gpu.telemetry?.usage?.quality === "derived" ? this.i18n.tr("Activity (non-idle)") : this.i18n.tr("Usage / activity"), "gpu"],
                    ["memory.used", memoryName, "gpu"], ["memory.total", `${memoryName} ${this.i18n.text("total")}`, "gpu"],
                    ["memory.usage", this.i18n.tr("Memory activity"), "gpu"],
                    ["memory.shared.used", "GTT", "gpu"], ["memory.shared.total", `GTT ${this.i18n.text("total")}`, "gpu"],
                    ["clock.core", this.i18n.tr("Actual clock"), "gpu"],
                    ["clock.requested", this.i18n.tr("Requested clock"), "gpu"],
                    ["clock.memory", this.i18n.tr("Memory clock"), "gpu"],
                    ["temperature", this.i18n.tr("Temperature"), "temperature"],
                    ["power", this.i18n.text("power"), "power"], ["fan.rpm", this.i18n.tr("Fan RPM"), "fan"],
                    ["fan.percent", gpu.fanPercentKind === "pwm" ? this.i18n.tr("PWM / fan duty") : this.i18n.tr("Fan %"), "fan"]
                ];
                for (const [suffix, label, icon] of gpuRows) {
                    if (!caps.has(suffix))
                        continue;
                    const id = `${groupId}:${suffix}`;
                    activeRows.add(id);
                    this.row(parent, id, label, "--", true, icon, CinnaMetrics.metricIdForGpu(gpu.id, suffix));
                }
            }
            const batteryVisible = (snapshot.battery?.batteries.length ?? 0) > 0;
            this.batterySection.actor.visible = batteryVisible;
            if (this.batterySection._cinnametricsSeparator)
                this.batterySection._cinnametricsSeparator.actor.visible = batteryVisible;
            const batteryParent = this.deviceParent(this.batterySection, "battery-devices", snapshot.battery?.batteries.length ?? 0, activeGroups);
            for (const battery of snapshot.battery?.batteries ?? []) {
                const groupId = `battery:${battery.id}`;
                activeGroups.add(groupId);
                const parent = this.group(batteryParent, groupId, battery.model || battery.name, "battery");
                const caps = new Set(battery.capabilities ?? [
                    ...(battery.capacityPercent !== null ? ["capacity"] : []), "status",
                    ...(battery.energyNowWh !== null ? ["energy.now"] : []), ...(battery.energyFullWh !== null ? ["energy.full"] : []),
                    ...(battery.energyFullDesignWh !== null ? ["energy.design"] : []), ...(battery.powerWatts !== null ? ["power"] : []),
                    ...(battery.healthPercent !== null ? ["health"] : []), ...(battery.cycleCount !== null ? ["cycles"] : []),
                    ...(battery.timeToEmptySeconds !== null || battery.timeToFullSeconds !== null ? ["remaining"] : []),
                    ...(battery.voltageVolts !== null ? ["voltage"] : []), ...(battery.currentAmps !== null ? ["current"] : [])
                ]);
                for (const [suffix, label, icon] of [
                    ["capacity", this.i18n.tr("Charge"), "battery"], ["status", this.i18n.tr("Status"), "battery"],
                    ["energy.now", this.i18n.tr("Current energy"), "battery"], ["energy.full", this.i18n.tr("Full energy"), "battery"],
                    ["energy.design", this.i18n.tr("Design energy"), "battery"], ["power", this.i18n.text("power"), "power"], ["health", this.i18n.text("health"), "battery"], ["cycles", this.i18n.text("cycles"), "battery"],
                    ["remaining", this.i18n.text("remaining"), "battery"], ["voltage", this.i18n.text("voltage"), "battery"], ["current", this.i18n.text("current"), "battery"]
                ]) {
                    if (!caps.has(suffix))
                        continue;
                    const id = `${groupId}:${suffix}`;
                    activeRows.add(id);
                    this.row(parent, id, label, "--", true, icon, CinnaMetrics.metricIdForBattery(battery.id, suffix));
                }
            }
            const counts = new Map(), labels = new Map();
            for (const reading of snapshot.hardware.sensors) {
                const sensor = reading.sensor;
                if (!labels.has(sensor.groupId)) {
                    const number = (counts.get(sensor.group) ?? 0) + 1;
                    counts.set(sensor.group, number);
                    labels.set(sensor.groupId, `${this.i18n.group(sensor.group)} #${number}`);
                }
                const groupId = `hw:${sensor.groupId}`;
                activeGroups.add(groupId);
                const parent = this.group(this.hardwareSection, groupId, labels.get(sensor.groupId), CinnaMetrics.hardwareIcon(sensor.group));
                const id = `sensor:${sensor.id}`;
                activeRows.add(id);
                const icon = sensor.kind === "fan" ? "fan" : sensor.kind === "power" || sensor.kind === "energy" ? "power"
                    : sensor.kind === "temperature" ? CinnaMetrics.hardwareIcon(sensor.group) : "hardware";
                this.row(parent, id, this.i18n.sensorLabel(sensor.label), "--", true, icon, CinnaMetrics.metricIdForSensor(sensor.id));
            }
            this.pruneDynamicTopology(activeRows, activeGroups);
            for (const [id, row] of this.rows)
                if (row.dynamic)
                    row.item.actor.visible = activeRows.has(id);
            for (const [id, group] of this.groups)
                group.item.actor.visible = activeGroups.has(id);
            this.emptyHardware.actor.visible = snapshot.hardware.sensors.length === 0;
        }
        updateValues(snapshot) {
            const t = (key) => this.i18n.text(key);
            const glanceDecimals = CinnaMetrics.precisionProfileDecimals(this.options.precisionProfile);
            const percent = (value) => CinnaMetrics.formatPercentPrecision(value, glanceDecimals);
            const fixed = (value, suffix, decimals = 1) => value === null || value === undefined || !Number.isFinite(value) ? "--" : `${value.toFixed(decimals)} ${suffix}`;
            for (const [key, item] of this.headers)
                if (item.label.get_text() !== t(key))
                    item.label.set_text(t(key));
            this.configureItem.label.set_text(this.i18n.tr("Organize panel..."));
            this.groups.get("temperatures").item.label.set_text(this.i18n.tr("More CPU temperatures"));
            this.groups.get("cpu-details").item.label.set_text(this.i18n.tr("More CPU readings"));
            this.groups.get("power-domains").item.label.set_text(this.i18n.tr("Power domains"));
            this.groups.get("memory-details").item.label.set_text(this.i18n.tr("More memory readings"));
            this.groups.get("storage-details").item.label.set_text(this.i18n.text("storageDetails"));
            this.groups.get("storage-mounts").item.label.set_text(this.i18n.tr("Filesystems"));
            this.groups.get("storage-devices").item.label.set_text(this.i18n.tr("Block devices"));
            this.groups.get("gpu-devices").item.label.set_text(this.i18n.tr("Graphics devices"));
            this.groups.get("battery-devices").item.label.set_text(this.i18n.tr("Batteries"));
            this.groups.get("hardware-devices").item.label.set_text(this.i18n.tr("Devices and sensors"));
            this.rescanItem.label.set_text(t("rescan"));
            this.emptyHardware.label.set_text(t("noSensors"));
            this.groups.get("cores").item.label.set_text(`${t("logical")} (${snapshot.cpu?.cores.length ?? 0})`);
            this.groups.get("network-details").item.label.set_text(t("details"));
            this.set("cpu", "CPU", percent(snapshot.cpu?.percent));
            this.set("cpu-frequency", this.i18n.tr("Average frequency (logical CPUs)"), CinnaMetrics.formatFrequency(snapshot.cpu?.frequencyAverageMHz));
            const packagePowerCapable = (snapshot.powercap?.domains ?? []).some(domain => /(?:^|\b)(?:package|pkg)(?:[-_\s]*\d+)?(?:\b|$)/i.test(domain.name));
            const packagePowerRow = this.rows.get("cpu-package-power");
            if (packagePowerRow)
                packagePowerRow.item.actor.visible = packagePowerCapable;
            this.set("cpu-package-power", this.i18n.tr("Package power"), CinnaMetrics.formatPower(snapshot.powercap?.packagePowerWatts));
            this.set("cpu-load1", this.i18n.tr("Load 1 min"), snapshot.cpu?.load1 == null ? "--" : snapshot.cpu.load1.toFixed(2));
            this.set("cpu-load5", this.i18n.tr("Load 5 min"), snapshot.cpu?.load5 == null ? "--" : snapshot.cpu.load5.toFixed(2));
            this.set("cpu-load15", this.i18n.tr("Load 15 min"), snapshot.cpu?.load15 == null ? "--" : snapshot.cpu.load15.toFixed(2));
            this.set("uptime", this.i18n.tr("Uptime"), CinnaMetrics.formatDuration(snapshot.cpu?.uptimeSeconds));
            const selected = CinnaMetrics.pickPrimaryTemperature(snapshot.hardware.sensors, this.options.temperatureSensor);
            const primary = CinnaMetrics.pickPrimaryTemperature(snapshot.hardware.sensors, "auto");
            this.set("cpu-temp-average", this.i18n.tr("Temperature"), CinnaMetrics.formatTemperature(CinnaMetrics.cpuAverageTemperature(snapshot.hardware.sensors), this.options.temperatureUnit, glanceDecimals));
            this.set("cpu-temp-selected", this.i18n.tr("Selected temperature"), selected ? CinnaMetrics.formatSensorValue(selected, this.i18n, this.options, glanceDecimals) : t("unavailable"));
            this.set("cpu-temp-primary", this.i18n.tr("Primary CPU"), primary ? CinnaMetrics.formatSensorValue(primary, this.i18n, this.options, glanceDecimals) : t("unavailable"));
            const m = snapshot.memory, n = snapshot.network;
            this.set("ram", this.i18n.tr("RAM usage"), percent(m?.percent));
            this.set("ram-used", this.i18n.tr("Used RAM"), CinnaMetrics.formatBytes(m?.usedBytes));
            this.set("ram-total", this.i18n.tr("Total RAM"), CinnaMetrics.formatBytes(m?.totalBytes));
            this.set("ram-combined", this.i18n.tr("Used / total"), `${CinnaMetrics.formatBytes(m?.usedBytes)} / ${CinnaMetrics.formatBytes(m?.totalBytes)}`);
            this.set("swap-total", this.i18n.tr("Swap total"), CinnaMetrics.formatBytes(m?.swapTotalBytes));
            this.set("available", t(m?.estimatedAvailable ? "estimated" : "available"), CinnaMetrics.formatBytes(m?.availableBytes));
            this.set("swap", t("swap"), m && m.swapTotalBytes === 0 ? t("noSwap") : CinnaMetrics.formatBytes(m?.swapUsedBytes));
            const storage = snapshot.storage?.root;
            this.set("storage-usage", this.i18n.tr("Usage of /"), percent(storage?.usedPercent));
            this.set("storage-free", this.i18n.tr("Free on /"), CinnaMetrics.formatBytes(storage?.freeBytes));
            this.set("storage-device", t("disk"), storage?.source || storage?.deviceName || t("unavailable"));
            this.set("storage-filesystem", t("filesystem"), storage?.fsType || t("unavailable"));
            this.set("storage-used", t("used"), CinnaMetrics.formatBytes(storage?.usedBytes));
            this.set("storage-total", t("total"), CinnaMetrics.formatBytes(storage?.totalBytes));
            this.set("storage-read", t("read"), CinnaMetrics.formatRate(storage?.readBytesPerSecond, this.options.rateUnit));
            this.set("storage-write", t("write"), CinnaMetrics.formatRate(storage?.writeBytesPerSecond, this.options.rateUnit));
            this.set("storage-read-iops", this.i18n.tr("Reads/s"), storage?.readsPerSecond == null ? "--" : `${storage.readsPerSecond.toFixed(storage.readsPerSecond >= 10 ? 0 : 1)} IOPS`);
            this.set("storage-write-iops", this.i18n.tr("Writes/s"), storage?.writesPerSecond == null ? "--" : `${storage.writesPerSecond.toFixed(storage.writesPerSecond >= 10 ? 0 : 1)} IOPS`);
            this.set("storage-activity", t("activity"), percent(storage?.utilizationPercent));
            this.set("storage-read-latency", this.i18n.tr("Read latency"), fixed(storage?.readLatencyMs, "ms", 1));
            this.set("storage-write-latency", this.i18n.tr("Write latency"), fixed(storage?.writeLatencyMs, "ms", 1));
            this.set("interface", t("interface"), n?.selected.join(" + ") || t("unavailable"));
            this.set("rx", t("download"), CinnaMetrics.formatRate(n?.rxBytesPerSecond, this.options.rateUnit));
            this.set("tx", t("upload"), CinnaMetrics.formatRate(n?.txBytesPerSecond, this.options.rateUnit));
            this.set("received", t("received"), CinnaMetrics.formatBytes(n?.rxBytesTotal));
            this.set("sent", t("sent"), CinnaMetrics.formatBytes(n?.txBytesTotal));
            const selectedIface = n?.selected.length === 1 ? n.interfaces.find(item => item.name === n.selected[0]) : undefined;
            const speedRow = this.rows.get("link-speed"), signalRow = this.rows.get("wifi-signal");
            if (speedRow)
                speedRow.item.actor.visible = Boolean(selectedIface?.speedCapable);
            if (signalRow)
                signalRow.item.actor.visible = Boolean(selectedIface?.wireless);
            this.set("link-speed", t("linkSpeed"), selectedIface?.speedMbps == null ? "--" : `${selectedIface.speedMbps} Mbps`);
            this.set("wifi-signal", t("signal"), selectedIface?.wirelessSignalDbm == null ? "--" : `${selectedIface.wirelessSignalDbm} dBm`);
            const seen = new Set();
            for (const core of snapshot.cpu?.cores ?? []) {
                const usage = `core:${core.id}`, freq = `corefreq:${core.id}`;
                seen.add(usage);
                seen.add(freq);
                this.set(usage, core.label, percent(core.percent));
                this.set(freq, `${core.label} · ${t("frequency")}`, CinnaMetrics.formatFrequency(core.frequencyMHz));
            }
            for (const domain of snapshot.powercap?.domains ?? []) {
                const powerId = `power:${domain.id}:power`, energyId = `power:${domain.id}:energy`;
                seen.add(powerId);
                seen.add(energyId);
                this.set(powerId, `${domain.name} · ${t("power")}`, CinnaMetrics.formatPower(domain.powerWatts));
                this.set(energyId, `${domain.name} · ${t("energy")}`, CinnaMetrics.formatEnergy(domain.energyJoules));
            }
            for (const network of n?.interfaces ?? []) {
                const id = `net:${network.name}`;
                const values = [["rx", t("download"), CinnaMetrics.formatRate(network.rxBytesPerSecond, this.options.rateUnit)],
                    ["tx", t("upload"), CinnaMetrics.formatRate(network.txBytesPerSecond, this.options.rateUnit)], ["received", t("received"), CinnaMetrics.formatBytes(network.rxBytes)],
                    ["sent", t("sent"), CinnaMetrics.formatBytes(network.txBytes)], ["speed", t("linkSpeed"), network.speedMbps == null ? "--" : `${network.speedMbps} Mbps`],
                    ["signal", t("signal"), network.wirelessSignalDbm == null ? "--" : `${network.wirelessSignalDbm} dBm`],
                    ["quality", network.wirelessQualityEstimated ? this.i18n.tr("Wi-Fi quality (estimate)") : this.i18n.tr("Wi-Fi quality"), percent(network.wirelessQualityPercent)],
                    ["state", t("state"), `${this.i18n.networkState(network.state)} / ${t(network.physical ? "physical" : "virtual")}`]];
                for (const [suffix, title, value] of values) {
                    seen.add(`${id}:${suffix}`);
                    this.set(`${id}:${suffix}`, title, value);
                }
            }
            for (const mount of snapshot.storage?.mounts ?? []) {
                const id = `mount:${mount.path}`;
                const values = [["usage", t("usage"), percent(mount.usedPercent)], ["used", t("used"), CinnaMetrics.formatBytes(mount.usedBytes)],
                    ["free", t("free"), CinnaMetrics.formatBytes(mount.freeBytes)], ["total", t("total"), CinnaMetrics.formatBytes(mount.totalBytes)]];
                for (const [suffix, title, value] of values) {
                    seen.add(`${id}:${suffix}`);
                    this.set(`${id}:${suffix}`, title, value);
                }
            }
            for (const device of snapshot.storage?.devices ?? []) {
                const id = `disk:${device.stableId || device.name}`;
                const formatIops = (value) => value == null ? "--" : `${value.toFixed(value >= 10 ? 0 : 1)} IOPS`;
                const values = [["read.rate", t("read"), CinnaMetrics.formatRate(device.readBytesPerSecond, this.options.rateUnit)],
                    ["write.rate", t("write"), CinnaMetrics.formatRate(device.writeBytesPerSecond, this.options.rateUnit)], ["read.iops", this.i18n.tr("Read IOPS"), formatIops(device.readsPerSecond)],
                    ["write.iops", this.i18n.tr("Write IOPS"), formatIops(device.writesPerSecond)], ["utilization", t("activity"), percent(device.utilizationPercent)],
                    ["read.latency", this.i18n.tr("Read latency"), fixed(device.readLatencyMs, "ms")], ["write.latency", this.i18n.tr("Write latency"), fixed(device.writeLatencyMs, "ms")]];
                for (const [suffix, title, value] of values) {
                    seen.add(`${id}:${suffix}`);
                    this.set(`${id}:${suffix}`, title, value);
                }
            }
            for (const gpu of snapshot.gpu?.devices ?? []) {
                const id = `gpu:${gpu.id}`;
                const identity = [["driver", this.i18n.tr("Driver"), gpu.driver ?? "--"], ["pci", "PCI", gpu.pciAddress ?? "--"]];
                if (gpu.runtimeStatus)
                    identity.push(["runtime", this.i18n.tr("Power state"), this.gpuRuntimeText(gpu)]);
                const asleep = gpu.runtimeStatus === "suspended";
                for (const [suffix, title, value] of identity) {
                    seen.add(`${id}:${suffix}`);
                    this.set(`${id}:${suffix}`, title, value);
                }
                const memoryName = gpu.memoryKind === "gtt" ? "GTT" : gpu.memoryKind === "shared"
                    ? this.i18n.tr("Shared memory") : "VRAM";
                const values = [["usage", gpu.telemetry?.usage?.quality === "derived" ? this.i18n.tr("Activity (non-idle)") : this.i18n.tr("Usage"), percent(gpu.usagePercent)], ["memory.used", memoryName, CinnaMetrics.formatBytes(gpu.memoryUsedBytes)],
                    ["memory.total", `${memoryName} ${this.i18n.text("total")}`, CinnaMetrics.formatBytes(gpu.memoryTotalBytes)], ["memory.usage", this.i18n.tr("Memory activity"), percent(gpu.memoryUsagePercent)],
                    ["memory.shared.used", "GTT", CinnaMetrics.formatBytes(gpu.sharedMemoryUsedBytes)], ["memory.shared.total", `GTT ${this.i18n.text("total")}`, CinnaMetrics.formatBytes(gpu.sharedMemoryTotalBytes)],
                    ["clock.core", this.i18n.tr("Actual clock"), gpu.coreClockMHz === 0 ? t("idle") : CinnaMetrics.formatFrequency(gpu.coreClockMHz)],
                    ["clock.requested", this.i18n.tr("Requested clock"), CinnaMetrics.formatFrequency(gpu.requestedCoreClockMHz)],
                    ["clock.memory", this.i18n.tr("Memory clock"), CinnaMetrics.formatFrequency(gpu.memoryClockMHz)], ["temperature", this.i18n.tr("Temperature"), CinnaMetrics.formatTemperature(gpu.temperatureCelsius, this.options.temperatureUnit, glanceDecimals)],
                    ["power", t("power"), CinnaMetrics.formatPower(gpu.powerWatts)], ["fan.rpm", this.i18n.tr("Fan RPM"), gpu.fanRpm == null ? "--" : `${Math.round(gpu.fanRpm)} RPM`],
                    ["fan.percent", gpu.fanPercentKind === "pwm" ? this.i18n.tr("PWM / fan duty") : this.i18n.tr("Fan %"), percent(gpu.fanPercent)]];
                for (const [suffix, title, value] of values) {
                    seen.add(`${id}:${suffix}`);
                    this.set(`${id}:${suffix}`, title, asleep ? t("suspended") : value);
                }
            }
            for (const battery of snapshot.battery?.batteries ?? []) {
                const id = `battery:${battery.id}`;
                const remaining = battery.timeToEmptySeconds ?? battery.timeToFullSeconds;
                const values = [["capacity", this.i18n.tr("Charge"), percent(battery.capacityPercent)],
                    ["status", this.i18n.tr("Status"), this.i18n.batteryStatus(battery.status)],
                    ["energy.now", this.i18n.tr("Current energy"), battery.energyNowWh == null ? "--" : `${battery.energyNowWh.toFixed(1)} Wh`],
                    ["energy.full", this.i18n.tr("Full energy"), battery.energyFullWh == null ? "--" : `${battery.energyFullWh.toFixed(1)} Wh`],
                    ["energy.design", this.i18n.tr("Design energy"), battery.energyFullDesignWh == null ? "--" : `${battery.energyFullDesignWh.toFixed(1)} Wh`],
                    ["power", t("power"), CinnaMetrics.formatPower(battery.powerWatts)], ["health", t("health"), percent(battery.healthPercent)],
                    ["cycles", t("cycles"), battery.cycleCount == null ? "--" : String(battery.cycleCount)], ["remaining", t("remaining"), CinnaMetrics.formatDuration(remaining)],
                    ["voltage", t("voltage"), CinnaMetrics.formatVoltage(battery.voltageVolts)], ["current", t("current"), CinnaMetrics.formatCurrent(battery.currentAmps)]];
                for (const [suffix, title, value] of values) {
                    seen.add(`${id}:${suffix}`);
                    this.set(`${id}:${suffix}`, title, value);
                }
            }
            for (const reading of snapshot.hardware.sensors) {
                const id = `sensor:${reading.sensor.id}`;
                seen.add(id);
                this.set(id, this.i18n.sensorLabel(reading.sensor.label), CinnaMetrics.formatSensorValue(reading, this.i18n, this.options, glanceDecimals));
            }
            for (const [id, row] of this.rows)
                if (row.dynamic && !seen.has(id))
                    this.set(id, row.lastName, t("unavailable"));
        }
        destroy() {
            if (this.disposed)
                return;
            // Disconnect our submenu accordion handlers before native close emits
            // their final state changes during teardown.
            this.menu.disconnect(this.openSignal);
            for (const group of this.groups.values())
                group.item.menu.disconnect(group.openSignal);
            // Close deepest child menus BEFORE disposing their ScrollViews. Let the
            // native menu manager release its grabs/references while actors still exist.
            for (const group of Array.from(this.groups.values()).reverse())
                if (group.item.menu.isOpen)
                    group.item.menu.close(false);
            this.disposed = true;
            this.menu.close(false);
            this.menu.destroy(); // destroy signals also deregister child menus from manager
            this.manager.removeMenu(this.menu); // compatibility fallback; no-op if already removed
            this.rows.clear();
            this.groups.clear();
            this.headers.clear();
            this.iconActors.clear();
            this.columnIcons.clear();
            this.snapshot = null;
            this.alertStates = new Map();
        }
    }
    CinnaMetrics.MetricsMenu = MetricsMenu;
})(CinnaMetrics || (CinnaMetrics = {}));
// SPDX-License-Identifier: GPL-3.0-or-later
const Applet = imports.ui.applet;
const Mainloop = imports.mainloop;
const Settings = imports.ui.settings;
const GLibApplet = imports.gi.GLib;
const StApplet = imports.gi.St;
const CINNAMETRICS_VERSION = "0.9.1";
class CinnaMetricsApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.metricRegistry = new CinnaMetrics.MetricRegistry();
        this.overview = imports.ui.main?.overview;
        this.expo = imports.ui.main?.expo;
        this.compositorSignals = [];
        this.compositorQuietUntil = 0;
        this.alertEvaluator = new CinnaMetrics.AlertEvaluator();
        this.latestSnapshot = null;
        this.latestAlertStates = new Map();
        this.disposed = false;
        this.ready = false;
        this.choicesSignature = "";
        this.lastErrorAt = -Infinity;
        this.lastTooltip = "";
        this.tooltipAllocationSignal = null;
        this.tooltipRestoreSource = null;
        this.refreshInterval = 5;
        // v0.3 compatibility values are kept for one-time layout migration.
        this.showCpu = true;
        this.showMemory = true;
        this.showNetwork = true;
        this.showTemperature = true;
        this.memoryFormat = "percent";
        this.panelLayout = [];
        this.panelLayoutVersion = 0;
        this.temperatureSensor = "auto";
        this.temperatureUnit = "celsius";
        this.networkInterface = "auto";
        this.rateUnit = "bytes";
        this.panelSpacing = 2;
        this.precisionProfile = "clean";
        this.iconSource = "applet";
        this.panelStyle = "icons";
        this.popupIcons = true;
        this.panelLabels = false;
        this.popupClickToggle = true;
        this.popupShowStatus = true;
        this.popupShowHint = true;
        this.popupCompact = true;
        this.popupRememberGroups = false;
        this.iconFallback = true;
        this.iconSize = 0;
        this.panelFixedWidths = false;
        this.systemCpuIcon = "";
        this.systemMemoryIcon = "";
        this.systemTemperatureIcon = "";
        this.systemDownloadIcon = "";
        this.systemUploadIcon = "";
        this.alertsEnabled = true;
        this.spikeAlertsEnabled = true;
        this.alertPulseStyle = "subtle";
        this.alertPopupColors = true;
        this.customAlertThresholds = false;
        this.cpuAlertAttention = 70;
        this.cpuAlertWarning = 85;
        this.cpuAlertCritical = 90;
        this.cpuSpikeThreshold = 25;
        this.ramAlertAttention = 75;
        this.ramAlertWarning = 85;
        this.ramAlertCritical = 95;
        this.ramSpikeThreshold = 12;
        this.storageAlertAttention = 80;
        this.storageAlertWarning = 90;
        this.storageAlertCritical = 95;
        this.storageSpikeThreshold = 10;
        this.temperatureAlertAttention = 75;
        this.temperatureAlertWarning = 85;
        this.temperatureAlertCritical = 95;
        this.temperatureSpikeThreshold = 10;
        this.batteryAlertAttention = 20;
        this.batteryAlertWarning = 10;
        this.batteryAlertCritical = 5;
        this.resettableKeys = [];
        this.appliedLayout = "";
        this.samplesReceived = 0;
        this.metadata = metadata;
        this.orientation = orientation;
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);
        CinnaMetrics.configureTranslations(metadata.uuid);
        this.i18n = new CinnaMetrics.I18n();
        // Cinnamon intentionally hides panel tooltips when the owning applet is
        // reallocated. Metric text can change the applet width every sample, so
        // restore a tooltip that was already visible while the pointer stays put.
        this.tooltipAllocationSignal = this.actor.connect("notify::allocation", () => this.onAppletAllocationChanged());
        this.sensorManager = new CinnaMetrics.SensorManager(new CinnaMetrics.FileReader());
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        const bindings = [
            ["refresh-interval", "refreshInterval"],
            ["show-cpu", "showCpu"], ["show-memory", "showMemory"], ["show-network", "showNetwork"],
            ["show-temperature", "showTemperature"], ["memory-format", "memoryFormat"],
            ["panel-labels", "panelLabels"], ["popup-click-toggle", "popupClickToggle"],
            ["popup-show-status", "popupShowStatus"], ["popup-show-hint", "popupShowHint"], ["popup-compact", "popupCompact"], ["popup-remember-groups", "popupRememberGroups"],
            ["panel-layout", "panelLayout"], ["panel-layout-version", "panelLayoutVersion"],
            ["temperature-sensor", "temperatureSensor"], ["temperature-unit", "temperatureUnit"],
            ["network-interface", "networkInterface"], ["rate-unit", "rateUnit"], ["panel-spacing", "panelSpacing"], ["panel-fixed-widths", "panelFixedWidths"],
            ["precision-profile", "precisionProfile"],
            ["icon-source", "iconSource"], ["panel-style", "panelStyle"], ["popup-icons", "popupIcons"],
            ["icon-fallback", "iconFallback"], ["icon-size", "iconSize"], ["system-cpu-icon", "systemCpuIcon"],
            ["system-memory-icon", "systemMemoryIcon"], ["system-temperature-icon", "systemTemperatureIcon"],
            ["system-download-icon", "systemDownloadIcon"], ["system-upload-icon", "systemUploadIcon"],
            ["alerts-enabled", "alertsEnabled"], ["spike-alerts-enabled", "spikeAlertsEnabled"],
            ["alert-pulse-style", "alertPulseStyle"], ["alert-popup-colors", "alertPopupColors"],
            ["custom-alert-thresholds", "customAlertThresholds"],
            ["cpu-alert-attention", "cpuAlertAttention"], ["cpu-alert-warning", "cpuAlertWarning"], ["cpu-alert-critical", "cpuAlertCritical"],
            ["cpu-spike-threshold", "cpuSpikeThreshold"], ["ram-alert-attention", "ramAlertAttention"], ["ram-alert-warning", "ramAlertWarning"],
            ["ram-alert-critical", "ramAlertCritical"], ["ram-spike-threshold", "ramSpikeThreshold"],
            ["storage-alert-attention", "storageAlertAttention"], ["storage-alert-warning", "storageAlertWarning"],
            ["storage-alert-critical", "storageAlertCritical"], ["storage-spike-threshold", "storageSpikeThreshold"],
            ["temperature-alert-attention", "temperatureAlertAttention"], ["temperature-alert-warning", "temperatureAlertWarning"],
            ["temperature-alert-critical", "temperatureAlertCritical"], ["temperature-spike-threshold", "temperatureSpikeThreshold"],
            ["battery-alert-attention", "batteryAlertAttention"], ["battery-alert-warning", "batteryAlertWarning"],
            ["battery-alert-critical", "batteryAlertCritical"]
        ];
        for (const [key, property] of bindings)
            this.settings.bind(key, property, () => this.onSettingsChanged(key));
        this.resettableKeys = bindings.map(([key]) => key).filter(key => this.isResettable(key));
        this.restoreChoices();
        this.migratePanelLayout();
        this.icons = new CinnaMetrics.IconService(metadata.path ?? "", () => this.refreshAppearance());
        this.panelView = new CinnaMetrics.PanelView(this.icons, this.metricRegistry, this.i18n, orientation);
        this.actor.add(this.panelView.actor, { x_align: StApplet.Align.MIDDLE, x_fill: false, y_align: StApplet.Align.MIDDLE, y_fill: false });
        this.metricsMenu = new CinnaMetrics.MetricsMenu(this, orientation, this.i18n, this.options(), () => this.sensorManager.requestRescan(), this.icons, this.appearance(), metric => this.togglePanelMetric(metric), () => this.configureApplet(0));
        this.metricsMenu.setInteraction(this.interaction());
        this.metricsMenu.setPinnedMetrics(CinnaMetrics.pinnedMetricIds(this.layout()));
        const host = {
            now: () => GLibApplet.get_monotonic_time() / 1000,
            schedule: (ms, callback) => Mainloop.timeout_add(Math.ceil(ms), () => { callback(); return GLibApplet.SOURCE_REMOVE; }),
            cancel: id => Mainloop.source_remove(id),
        };
        const holdThroughHandoff = () => { this.compositorQuietUntil = host.now() + 95; };
        for (const source of [this.overview, this.expo]) {
            if (!source || typeof source.connect !== "function")
                continue;
            this.compositorSignals.push({ source, id: source.connect("shown", holdThroughHandoff) }, { source, id: source.connect("hidden", holdThroughHandoff) });
        }
        this.loop = new CinnaMetrics.SamplingLoop(host, () => this.sensorManager.sample(this.networkInterface, this.sampleDemand()), snapshot => this.receive(snapshot), error => this.reportError(error), () => this.overview?.animationInProgress === true || this.expo?.animationInProgress === true || host.now() < this.compositorQuietUntil);
        this.set_applet_tooltip(this.i18n.text("loading"));
        this.ready = true;
        // First sample starts now. A one-shot follow-up shortly afterwards warms
        // delta-based CPU/network/disk/GPU readings; the recurring cadence remains 5 s.
        this.loop.start(this.refreshInterval, 300);
    }
    onAppletAllocationChanged() {
        const tooltip = this._applet_tooltip;
        if (this.disposed || !this.actor.has_pointer || !tooltip?.visible || tooltip.preventShow)
            return;
        this.scheduleTooltipRestore();
    }
    scheduleTooltipRestore() {
        if (this.tooltipRestoreSource !== null)
            Mainloop.source_remove(this.tooltipRestoreSource);
        // Two idle turns make this run after Cinnamon's own allocation-triggered
        // tooltip hide regardless of signal callback ordering.
        this.tooltipRestoreSource = Mainloop.idle_add(() => {
            if (this.disposed) {
                this.tooltipRestoreSource = null;
                return GLibApplet.SOURCE_REMOVE;
            }
            this.tooltipRestoreSource = Mainloop.idle_add(() => {
                this.tooltipRestoreSource = null;
                const tooltip = this._applet_tooltip;
                if (!this.disposed && this.actor.has_pointer && tooltip && !tooltip.preventShow && tooltip.mousePosition) {
                    try {
                        tooltip.show();
                    }
                    catch (error) {
                        this.reportError(error);
                    }
                }
                return GLibApplet.SOURCE_REMOVE;
            });
            return GLibApplet.SOURCE_REMOVE;
        });
    }
    updateTooltip(text) {
        if (text === this.lastTooltip)
            return;
        const tooltip = this._applet_tooltip;
        const wasVisible = Boolean(tooltip?.visible && this.actor.has_pointer && !tooltip.preventShow);
        this.set_applet_tooltip(text);
        this.lastTooltip = text;
        // Reposition after the tooltip text itself changes size, without requiring
        // another mouse movement and without interrupting a visible summary.
        if (wasVisible)
            this.scheduleTooltipRestore();
    }
    options() {
        return { showCpu: this.showCpu, showMemory: this.showMemory, showNetwork: this.showNetwork,
            showTemperature: this.showTemperature, temperatureSensor: this.temperatureSensor,
            temperatureUnit: this.temperatureUnit, networkInterface: this.networkInterface, rateUnit: this.rateUnit,
            memoryFormat: this.memoryFormat, panelSpacing: this.panelSpacing, precisionProfile: this.precisionProfile };
    }
    /** Hidden readings stay in the snapshot but are refreshed in the background. */
    sampleDemand() {
        const metrics = new Set(CinnaMetrics.pinnedMetricIds(this.layout()));
        if (metrics.has("temperature.selected") && this.temperatureSensor !== "auto")
            metrics.add(CinnaMetrics.metricIdForSensor(this.temperatureSensor));
        return { everything: Boolean(this.metricsMenu.menu.isOpen), metrics };
    }
    layout() { return CinnaMetrics.normalizePanelLayout(this.panelLayout); }
    animationsEnabled() {
        try {
            return StApplet.Settings?.get?.()?.animations_enabled !== false;
        }
        catch (_) {
            return true;
        }
    }
    alertOptions() {
        return { levelsEnabled: this.alertsEnabled, spikesEnabled: this.spikeAlertsEnabled && this.animationsEnabled(), popupColors: this.alertPopupColors,
            pulseStyle: this.alertPulseStyle, customThresholds: this.customAlertThresholds, refreshIntervalSeconds: this.refreshInterval,
            cpuAttention: this.cpuAlertAttention, cpuWarning: this.cpuAlertWarning, cpuCritical: this.cpuAlertCritical, cpuSpike: this.cpuSpikeThreshold,
            ramAttention: this.ramAlertAttention, ramWarning: this.ramAlertWarning, ramCritical: this.ramAlertCritical, ramSpike: this.ramSpikeThreshold,
            storageAttention: this.storageAlertAttention, storageWarning: this.storageAlertWarning, storageCritical: this.storageAlertCritical,
            storageSpike: this.storageSpikeThreshold, temperatureAttention: this.temperatureAlertAttention,
            temperatureWarning: this.temperatureAlertWarning, temperatureCritical: this.temperatureAlertCritical,
            temperatureSpike: this.temperatureSpikeThreshold, batteryAttention: this.batteryAlertAttention,
            batteryWarning: this.batteryAlertWarning, batteryCritical: this.batteryAlertCritical };
    }
    isAlertSetting(key) {
        return key.startsWith("alert") || key.startsWith("spike-alert") || key.startsWith("custom-alert")
            || /^(?:cpu|ram|storage|temperature|battery)-(?:alert|spike)-/.test(key);
    }
    appearance() {
        return { iconSource: this.iconSource, panelStyle: this.panelLabels ? "icons-labels" : "icons", popupIcons: this.popupIcons,
            iconFallback: this.iconFallback, iconSize: this.iconSize, fixedWidths: this.panelFixedWidths,
            systemNames: { cpu: this.systemCpuIcon, memory: this.systemMemoryIcon, temperature: this.systemTemperatureIcon,
                download: this.systemDownloadIcon, upload: this.systemUploadIcon } };
    }
    interaction() {
        return { clickToggle: this.popupClickToggle, showStatus: this.popupShowStatus,
            showHint: this.popupShowHint, compact: this.popupCompact, rememberGroups: this.popupRememberGroups };
    }
    automaticIconSize() { return this.getPanelIconSize(imports.gi.St.IconType.SYMBOLIC) || 16; }
    writeSetting(key, value) {
        try {
            this.settings.setValue(key, value);
        }
        catch (error) {
            this.reportError(error);
        }
    }
    writePanelLayout(layout) {
        const clean = CinnaMetrics.normalizePanelLayout(layout);
        if (CinnaMetrics.panelLayoutEquals(clean, this.layout()))
            return;
        // bind() creates a persistent property setter. Assigning to the bound field
        // and calling setValue() used to save twice. Native setValue() does NOT invoke
        // its own change callback; explicitly refresh once after this one write.
        this.writeSetting("panel-layout", clean);
        if (this.ready)
            this.onSettingsChanged("panel-layout");
    }
    /**
     * After an applet update Cinnamon resets every combobox value missing from the
     * schema's own options (all detected sensors and interfaces) and, up to 6.6,
     * spin buttons at their limits. "generic" values survive, so keep a copy there.
     */
    isResettable(key) {
        return /^(?:temperature-sensor|network-interface|refresh-interval|panel-spacing)$/.test(key)
            || /-(?:alert-(?:attention|warning|critical)|spike-threshold)$/.test(key);
    }
    restoreChoices() {
        const saved = this.settings.getValue("saved-choices");
        if (saved && typeof saved === "object")
            for (const key of this.resettableKeys) {
                const value = saved[key];
                if (value !== undefined && this.settings.getValue(key) === this.settings.getDefaultValue(key))
                    this.writeSetting(key, value);
            }
        this.rememberChoices();
    }
    rememberChoices() {
        const choices = {};
        for (const key of this.resettableKeys) {
            const value = this.settings.getValue(key);
            if (value !== this.settings.getDefaultValue(key))
                choices[key] = value;
        }
        if (JSON.stringify(choices) !== JSON.stringify(this.settings.getValue("saved-choices")))
            this.writeSetting("saved-choices", choices);
    }
    migratePanelLayout() {
        const version = Number(this.panelLayoutVersion) || 0;
        if (version >= CinnaMetrics.PANEL_LAYOUT_VERSION)
            return;
        let migrated = version >= 1 ? this.layout() : CinnaMetrics.migrateLegacyPanel({
            showCpu: Boolean(this.showCpu), showMemory: Boolean(this.showMemory), showTemperature: Boolean(this.showTemperature),
            showNetwork: Boolean(this.showNetwork), memoryFormat: this.memoryFormat
        });
        if (version >= 1 && version < 3)
            migrated = CinnaMetrics.migrateDefaultTemperatureV3(migrated);
        if (version >= 1 && version < 4)
            migrated = CinnaMetrics.migrateDefaultPrecisionV4(migrated);
        this.writeSetting("panel-layout", migrated);
        this.writeSetting("panel-labels", this.panelStyle !== "icons");
        if (this.panelStyle === "text")
            this.writeSetting("icon-source", "none");
        this.writeSetting("panel-layout-version", CinnaMetrics.PANEL_LAYOUT_VERSION);
    }
    on_reset_panel_layout() {
        this.writePanelLayout(CinnaMetrics.migrateLegacyPanel({ showCpu: true, showMemory: true, showTemperature: true,
            showNetwork: true, memoryFormat: "percent" }));
    }
    on_clear_panel_layout() { this.writePanelLayout(this.layout().map(row => ({ ...row, enabled: false }))); }
    on_rescan_sensors() { if (this.ready && !this.disposed)
        this.sensorManager.requestRescan(); }
    togglePanelMetric(metric) {
        const next = CinnaMetrics.toggleMetricInLayout(this.layout(), metric);
        this.writePanelLayout(next);
    }
    refreshAppearance() {
        if (!this.ready || this.disposed)
            return;
        this.metricsMenu.setAppearance(this.appearance());
        if (this.latestSnapshot)
            this.present(this.latestSnapshot);
    }
    on_applet_added_to_panel() {
        CinnaMetrics.configureTranslations(this.metadata.uuid);
        this.lastTooltip = "";
        this.refreshAppearance();
    }
    on_panel_height_changed() { this.refreshAppearance(); }
    on_panel_icon_size_changed() { this.refreshAppearance(); }
    on_orientation_changed(orientation) {
        this.orientation = orientation;
        // AppletPopupMenu and PanelItemTooltip already follow Cinnamon's native
        // orientation-changed signal. Only our metric actor needs explicit reflow.
        if (!this.ready || this.disposed || !this.panelView)
            return;
        this.panelView.setOrientation(orientation);
        if (this.latestSnapshot)
            this.present(this.latestSnapshot);
    }
    on_applet_clicked() {
        if (!this.ready || this.disposed)
            return;
        this.metricsMenu.toggle();
        // Show the last known values at once; bring the hidden ones up to date next.
        if (this.metricsMenu.menu.isOpen)
            this.loop.sampleSoon();
    }
    /** Migrate persisted dynamic metric ids only after the current hardware
     * topology has been discovered. Kernel names such as sda/card0 are not
     * stable enough for user configuration; MetricRegistry records the safe
     * replacement when it can prove the same device identity. */
    migrateDiscoveredMetricIds() {
        const current = this.layout();
        let changed = false;
        const migrated = current.map(row => {
            const metric = this.metricRegistry.migrationTarget(row.metric);
            if (metric === row.metric)
                return row;
            changed = true;
            return { ...row, metric };
        });
        if (changed) {
            this.writeSetting("panel-layout", migrated);
            this.metricsMenu.setPinnedMetrics(CinnaMetrics.pinnedMetricIds(migrated));
        }
    }
    onSettingsChanged(key) {
        if (!this.ready || this.disposed)
            return;
        // Never write back to a bound property from its change callback.
        if (this.resettableKeys.includes(key))
            this.rememberChoices();
        // "Reset to defaults" and "Import" also replace the internal values. Without
        // its version the layout would be rebuilt as a legacy one at the next start.
        if (key === "panel-layout-version") {
            if (Number(this.panelLayoutVersion) >= 1)
                this.migratePanelLayout();
            else
                this.writeSetting("panel-layout-version", CinnaMetrics.PANEL_LAYOUT_VERSION);
        }
        this.choicesSignature = ""; // compare the stored catalog again
        // Up to Cinnamon 6.6 arrays are compared by identity, so changing anything in
        // the settings window also reports an identical panel-layout.
        const layout = JSON.stringify(this.layout());
        if (key === "panel-layout" && layout === this.appliedLayout)
            return;
        this.appliedLayout = layout;
        this.metricsMenu.setInteraction(this.interaction());
        this.metricsMenu.setAppearance(this.appearance());
        this.metricsMenu.setPinnedMetrics(CinnaMetrics.pinnedMetricIds(this.layout()));
        if (key === "refresh-interval")
            this.loop.setInterval(this.refreshInterval);
        // These can put a reading on screen that was not being sampled every time.
        if (/^(?:network-interface|temperature-sensor)$/.test(key) || (key === "panel-layout" && !this.metricsMenu.menu.isOpen))
            this.loop.sampleSoon();
        if (this.latestSnapshot) {
            this.metricRegistry.update(this.latestSnapshot, this.options(), this.i18n);
            if (this.isAlertSetting(key) || key === "refresh-interval" || key === "temperature-sensor")
                this.latestAlertStates = this.alertEvaluator.evaluate(this.latestSnapshot, this.metricRegistry, this.options(), this.alertOptions(), false);
            this.migrateDiscoveredMetricIds();
            this.present(this.latestSnapshot);
            this.updateChoices(this.latestSnapshot);
        }
    }
    receive(snapshot) {
        if (this.disposed)
            return;
        this.latestSnapshot = snapshot;
        this.samplesReceived++;
        this.metricRegistry.update(snapshot, this.options(), this.i18n);
        this.latestAlertStates = this.alertEvaluator.evaluate(snapshot, this.metricRegistry, this.options(), this.alertOptions(), true);
        this.migrateDiscoveredMetricIds();
        this.present(snapshot);
        this.updateChoices(snapshot);
        if (snapshot.errors.length)
            this.reportError(new Error(`Provider failure: ${snapshot.errors.join(", ")}`));
    }
    present(snapshot) {
        const options = this.options();
        const layout = this.layout();
        // Cinnamon's _panelHeight is the panel thickness: its width when vertical.
        this.panelView.setPanelThickness(Number(this._panelHeight) || 0);
        this.panelView.update(snapshot, options, this.appearance(), layout, this.automaticIconSize(), this.latestAlertStates, this.alertOptions());
        this.actor.accessible_name = this.panelView.actor.accessible_name;
        this.updateTooltip(CinnaMetrics.formatTooltipSummary(snapshot, options, layout, this.metricRegistry, this.i18n, { version: CINNAMETRICS_VERSION, refreshInterval: this.refreshInterval, maxMetricRows: 8 }));
        this.metricsMenu.receive(snapshot, options, this.latestAlertStates, this.alertPopupColors);
    }
    updateChoices(snapshot) {
        // The first sample still lacks everything measured as a difference.
        if (this.samplesReceived < 2)
            return;
        const signature = JSON.stringify([this.metricRegistry.revision, this.temperatureSensor, this.networkInterface]);
        if (signature === this.choicesSignature)
            return;
        this.choicesSignature = signature;
        const sensors = { [this.i18n.text("auto")]: "auto" };
        const networks = { [this.i18n.text("auto")]: "auto", [this.i18n.text("sum")]: "sum" };
        const groups = new Map();
        for (const reading of snapshot.hardware.sensors) {
            const sensor = reading.sensor;
            if (sensor.kind !== "temperature")
                continue;
            if (!groups.has(sensor.groupId))
                groups.set(sensor.groupId, groups.size + 1);
            const stem = sensor.sourcePath.slice(sensor.sourcePath.lastIndexOf("/") + 1).replace("_input", "");
            sensors[`${this.i18n.group(sensor.group)} #${groups.get(sensor.groupId)} / ${this.i18n.sensorLabel(sensor.label)} (${stem})`] = sensor.id;
        }
        if (this.temperatureSensor !== "auto" && !Object.values(sensors).includes(this.temperatureSensor))
            sensors[this.i18n.text("missing")] = this.temperatureSensor;
        for (const iface of snapshot.network?.interfaces ?? [])
            networks[iface.name] = `iface:${iface.name}`;
        if (!["auto", "sum"].includes(this.networkInterface) && !Object.values(networks).includes(this.networkInterface))
            networks[this.i18n.text("missing")] = this.networkInterface;
        const definitions = this.metricRegistry.getAll().slice().sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
        const catalog = definitions.map(d => ({ id: d.id, label: d.label, shortLabel: d.shortLabel, group: d.group, kind: d.valueKind }));
        // Each call rewrites the whole settings file, synchronously up to Cinnamon 6.6.
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        if (!same(this.settings.getOptions("temperature-sensor"), sensors))
            this.settings.setOptions("temperature-sensor", sensors);
        if (!same(this.settings.getOptions("network-interface"), networks))
            this.settings.setOptions("network-interface", networks);
        if (!same(this.settings.getValue("metric-catalog"), catalog))
            this.writeSetting("metric-catalog", catalog);
    }
    reportError(error) {
        if (this.disposed)
            return;
        const now = GLibApplet.get_monotonic_time() / 1000000;
        if (now - this.lastErrorAt < 60)
            return;
        this.lastErrorAt = now;
        global.logError(error instanceof Error ? error : new Error(String(error)));
    }
    on_applet_removed_from_panel() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.ready = false;
        this.loop.stop();
        for (const entry of this.compositorSignals) {
            try {
                entry.source.disconnect(entry.id);
            }
            catch (_) { /* compositor may already be finalizing */ }
        }
        this.compositorSignals.length = 0;
        if (this.tooltipRestoreSource !== null) {
            Mainloop.source_remove(this.tooltipRestoreSource);
            this.tooltipRestoreSource = null;
        }
        if (this.tooltipAllocationSignal !== null) {
            try {
                this.actor.disconnect(this.tooltipAllocationSignal);
            }
            catch (_) { /* actor may already be finalizing */ }
            this.tooltipAllocationSignal = null;
        }
        this.alertEvaluator.reset();
        this.latestAlertStates = new Map();
        this.sensorManager.dispose();
        this.icons.dispose();
        try {
            this.metricsMenu.destroy();
        }
        finally {
            this.panelView.destroy();
            this.settings.finalize();
            this.latestSnapshot = null;
        }
    }
}
function main(metadata, orientation, panelHeight, instanceId) {
    return new CinnaMetricsApplet(metadata, orientation, panelHeight, instanceId);
}
