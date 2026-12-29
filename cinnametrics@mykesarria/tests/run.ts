declare const MockNative: any;
declare const process: { exitCode?: number };
declare const require: (id: string) => any;
namespace CinnaMetricsTests {
  const tests: [string, () => void | Promise<void>][] = [];
  const test = (name: string, fn: () => void | Promise<void>): void => { tests.push([name, fn]); };
  function assert(condition: unknown, message = "Assertion failed"): asserts condition { if (!condition) throw new Error(message); }
  function eq<T>(actual: T, expected: T, message = ""): void { assert(Object.is(actual, expected), `${message} expected ${expected}; got ${actual}`); }
  const near = (actual: number | null, expected: number): void => { assert(actual !== null && Math.abs(actual - expected) < 0.0001, `${actual} != ${expected}`); };
  async function flush(): Promise<void> { for (let i = 0; i < 150; i++) await Promise.resolve(); }
  function drainNativeIdle(): void {
    for (let pass = 0; pass < 10; pass++) {
      const entries = Array.from(MockNative.timers.entries()).filter((entry: any) => entry[1].ms === -1) as any[];
      if (!entries.length) return;
      for (const [id, timer] of entries) { MockNative.timers.delete(id); timer.fn(); }
    }
    throw new Error("Idle queue did not drain");
  }
  class Reader implements CinnaMetrics.SystemReader {
    files = new Map<string, string>(); dirs = new Map<string, readonly string[]>(); links = new Map<string, string>();
    filesystems = new Map<string, CinnaMetrics.FilesystemInfo>(); commands = new Map<string, string>();
    now = 0; lists = 0; reads: string[] = []; disposed = false;
    async readText(path: string): Promise<string | null> { this.reads.push(path); return this.files.get(path) ?? null; }
    async listFileNames(path: string): Promise<readonly string[]> { this.lists++; return this.dirs.get(path) ?? []; }
    async readLink(path: string): Promise<string | null> { return this.links.get(path) ?? null; }
    async queryFilesystem(path: string): Promise<CinnaMetrics.FilesystemInfo | null> { return this.filesystems.get(path) ?? null; }
    async runCommand(argv: readonly string[]): Promise<string | null> { return this.commands.get(argv.join(" ")) ?? null; }
    monotonicSeconds(): number { return this.now; }
    dispose(): void { this.disposed = true; }
  }
  const opts: CinnaMetrics.ViewOptions = { showCpu: true, showMemory: true, showNetwork: true, showTemperature: true,
    temperatureSensor: "auto", temperatureUnit: "celsius", networkInterface: "auto", rateUnit: "bytes", memoryFormat: "percent", panelSpacing: 2, precisionProfile: "clean" };
  function sensor(id = "cpu", chip = "coretemp", label = "Package id 0"): CinnaMetrics.SensorDefinition {
    return { id, providerId: "hwmon", groupId: `${chip}:device`, group: chip, devicePath: `/sys/devices/${chip}`,
      label, kind: "temperature", unit: "celsius", sourcePath: `/sys/${id}/temp1_input`, alarmPaths: [] };
  }
  function reading(value: number | null = 50, status: CinnaMetrics.ReadingStatus = "ok", s = sensor()): CinnaMetrics.SensorReading {
    return { sensor: s, value, status, alarm: false };
  }
  const memText = "MemTotal: 1000000 kB\nMemFree: 100000 kB\nMemAvailable: 250000 kB\nSwapTotal: 500000 kB\nSwapFree: 400000 kB\n";
  const cpuA = "cpu 100 0 50 850 0 0 0 0 0 0\ncpu0 50 0 25 425 0 0 0 0 0 0\ncpu1 50 0 25 425 0 0 0 0 0 0\n";
  const cpuB = "cpu 140 0 70 890 0 0 0 0 0 0\ncpu0 70 0 35 445 0 0 0 0 0 0\ncpu1 70 0 35 445 0 0 0 0 0 0\n";
  function netText(name = "eth0", rx = 1000, tx = 2000): string { return `${name}: ${rx} 0 0 0 0 0 0 0 ${tx} 0 0 0 0 0 0 0\n`; }
  function iface(name: string, physical: boolean, state = "up"): CinnaMetrics.NetworkInterface {
    return { name, physical, state, index: "1", rxBytes: 1000, txBytes: 2000, rxBytesPerSecond: 100, txBytesPerSecond: 200 };
  }
  function storageFixture(value = 50): CinnaMetrics.StorageMetrics {
    return { root: { path: "/", source: "/dev/nvme0n1p2", fsType: "ext4", deviceName: "nvme0n1p2",
      totalBytes: 512 * 1024 ** 3, usedBytes: 256 * 1024 ** 3, freeBytes: 256 * 1024 ** 3, usedPercent: 50,
      readBytesPerSecond: value * 1024, writeBytesPerSecond: value * 2048, readsPerSecond: 4, writesPerSecond: 2, utilizationPercent: 12 },
      devices: [] };
  }
  function snapshot(value = 50, sensors: readonly CinnaMetrics.SensorReading[] = [reading(value)]): CinnaMetrics.MetricsSnapshot {
    return { cpu: { percent: value, cores: [{ id: "cpu0", label: "CPU 0", percent: value }] },
      memory: CinnaMetrics.parseMemInfo(memText), network: CinnaMetrics.aggregateNetwork([iface("eth0", true)], ["eth0"]),
      storage: storageFixture(value), hardware: { sensors }, timestamp: value, errors: [] };
  }
  function hwReader(): Reader {
    const r = new Reader(); const base = "/sys/class/hwmon/hwmon0";
    r.dirs.set("/sys/class/hwmon", ["hwmon0"]);
    r.dirs.set(base, ["name", "temp1_label", "temp1_input", "fan1_input"]);
    r.links.set(base, "/sys/devices/platform/coretemp.0/hwmon/hwmon0");
    r.files.set(`${base}/name`, "coretemp\n"); r.files.set(`${base}/temp1_label`, "Package id 0\n");
    r.files.set(`${base}/temp1_input`, "51000\n"); r.files.set(`${base}/fan1_input`, "0\n"); return r;
  }
  const hwbase = "/sys/class/hwmon/hwmon0";
  function addHwFile(r: Reader, name: string, value: string): void {
    r.files.set(`${hwbase}/${name}`, value); r.dirs.set(hwbase, [...r.dirs.get(hwbase)!, name]);
  }
  function thinkCentreHwReader(): Reader {
    const r = new Reader();
    const root = "/sys/class/hwmon";
    const entries: {chip:string; link:string; files:Record<string,string>}[] = [
      { chip: "iwlwifi_1_8", link: "/sys/devices/virtual/thermal/iwlwifi/hwmon/hwmon0", files: { temp1_input: "29000\n" } },
      { chip: "spd5118", link: "/sys/devices/pci0000:00/0000:00:1f.4/i2c-0/0-0050/hwmon/hwmon1", files: {
        temp1_input: "46250\n", temp1_max: "55000\n", temp1_crit: "85000\n" } },
      { chip: "acpitz_0", link: "/sys/devices/virtual/thermal/acpitz/hwmon/hwmon2", files: { temp1_input: "47000\n" } },
      { chip: "coretemp", link: "/sys/devices/platform/coretemp.0/hwmon/hwmon3", files: {
        temp1_label: "Package id 0\n", temp1_input: "46000\n", temp1_max: "80000\n", temp1_crit: "100000\n",
        temp2_label: "Core 0\n", temp2_input: "45000\n", temp2_max: "80000\n", temp2_crit: "100000\n",
        temp3_label: "Core 4\n", temp3_input: "43000\n", temp3_max: "80000\n", temp3_crit: "100000\n",
        temp4_label: "Core 8\n", temp4_input: "44000\n", temp4_max: "80000\n", temp4_crit: "100000\n",
        temp5_label: "Core 12\n", temp5_input: "42000\n", temp5_max: "80000\n", temp5_crit: "100000\n",
        temp6_label: "Core 16\n", temp6_input: "44000\n", temp6_max: "80000\n", temp6_crit: "100000\n",
        temp7_label: "Core 20\n", temp7_input: "44000\n", temp7_max: "80000\n", temp7_crit: "100000\n",
        temp8_label: "Core 24\n", temp8_input: "44000\n", temp8_max: "80000\n", temp8_crit: "100000\n",
        temp9_label: "Core 25\n", temp9_input: "46000\n", temp9_max: "80000\n", temp9_crit: "100000\n",
        temp10_label: "Core 26\n", temp10_input: "46000\n", temp10_max: "80000\n", temp10_crit: "100000\n",
        temp11_label: "Core 27\n", temp11_input: "46000\n", temp11_max: "80000\n", temp11_crit: "100000\n",
        temp12_label: "Core 28\n", temp12_input: "43000\n", temp12_max: "80000\n", temp12_crit: "100000\n",
        temp13_label: "Core 29\n", temp13_input: "43000\n", temp13_max: "80000\n", temp13_crit: "100000\n",
        temp14_label: "Core 30\n", temp14_input: "43000\n", temp14_max: "80000\n", temp14_crit: "100000\n",
        temp15_label: "Core 31\n", temp15_input: "43000\n", temp15_max: "80000\n", temp15_crit: "100000\n" } },
      { chip: "nvme", link: "/sys/devices/pci0000:00/0000:00:01.0/0000:01:00.0/nvme/nvme0/hwmon/hwmon4", files: {
        temp1_label: "Composite\n", temp1_input: "35850\n", temp1_max: "82800\n", temp1_crit: "84800\n",
        temp2_label: "Sensor 1\n", temp2_input: "35850\n", temp2_max: "65261800\n" } },
    ];
    r.dirs.set(root, entries.map((_, i) => `hwmon${i}`));
    entries.forEach((entry, i) => {
      const base = `${root}/hwmon${i}`;
      r.links.set(base, entry.link);
      r.files.set(`${base}/name`, `${entry.chip}\n`);
      r.dirs.set(base, ["name", ...Object.keys(entry.files)]);
      for (const [name, value] of Object.entries(entry.files)) r.files.set(`${base}/${name}`, value);
    });
    return r;
  }

  test("CPU baseline regression: 60 percent", () => near(CinnaMetrics.calculateCpuPercent(CinnaMetrics.parseProcStat(cpuA)!, CinnaMetrics.parseProcStat(cpuB)!), 60));
  test("CPU guest and guest_nice are not counted twice", () => eq(CinnaMetrics.parseProcStat("cpu 100 20 30 850 0 0 0 0 50 10")!.total, 1000));
  test("CPU aggregate plus logical processors", () => eq(CinnaMetrics.parseProcStatAll(cpuA).size, 3));
  test("CPU rejects malformed/negative counters", () => { eq(CinnaMetrics.parseProcStat("cpu -1 0 0 2"), null); eq(CinnaMetrics.parseProcStat("cpu abc 0 0 2"), null); });
  test("CPU zero delta is unavailable, not a fake zero", () => eq(CinnaMetrics.calculateCpuPercent(CinnaMetrics.parseProcStat(cpuA)!, CinnaMetrics.parseProcStat(cpuA)!), null));
  test("CPU resets require a fresh baseline", () => eq(CinnaMetrics.calculateCpuPercent(CinnaMetrics.parseProcStat(cpuB)!, CinnaMetrics.parseProcStat(cpuA)!), null));
  test("Decreasing iowait is handled without a 100 percent spike", () => {
    const a = CinnaMetrics.parseProcStat("cpu 100 0 0 800 100 0 0 0")!;
    const b = CinnaMetrics.parseProcStat("cpu 110 0 0 890 90 0 0 0")!;
    near(CinnaMetrics.calculateCpuPercent(a, b), 10);
  });
  test("CPU provider warms up, computes deltas and invalidates failed reads", async () => {
    const r = new Reader(), p = new CinnaMetrics.CpuProvider(r); r.files.set("/proc/stat", cpuA);
    eq((await p.sample())!.percent, null); r.files.set("/proc/stat", cpuB); near((await p.sample())!.percent, 60);
    r.files.delete("/proc/stat"); eq(await p.sample(), null); r.files.set("/proc/stat", cpuB); eq((await p.sample())!.percent, null);
  });
  test("Logical CPU labels are sorted numerically", async () => {
    const r = new Reader(); r.files.set("/proc/stat", "cpu 1 2 3 4\ncpu10 1 2 3 4\ncpu2 1 2 3 4\ncpu1 1 2 3 4");
    eq((await new CinnaMetrics.CpuProvider(r).sample())!.cores.map(c => c.id).join(","), "cpu1,cpu2,cpu10");
  });
  test("RAM MemAvailable accounting and swap are consistent", () => { const m = CinnaMetrics.parseMemInfo(memText)!; near(m.percent, 75); near(m.swapPercent, 20); eq(m.usedBytes + m.availableBytes, m.totalBytes); });
  test("RAM old-kernel fallback is explicitly marked estimated", () => {
    const m = CinnaMetrics.parseMemInfo("MemTotal: 1000 kB\nMemFree: 100 kB\nBuffers: 50 kB\nCached: 200 kB\nSReclaimable: 50 kB\nShmem: 20 kB")!;
    eq(m.estimatedAvailable, true); near(m.percent, 62);
  });
  test("RAM impossible availability is clamped to total", () => near(CinnaMetrics.parseMemInfo("MemTotal: 1000 kB\nMemAvailable: 2000 kB")!.percent, 0));
  test("RAM missing total/available is not fabricated", () => { eq(CinnaMetrics.parseMemInfo("MemFree: 100 kB"), null); eq(CinnaMetrics.parseMemInfo("MemTotal: 100 kB"), null); });
  test("No swap is distinct from zero percent used swap", () => eq(CinnaMetrics.parseMemInfo("MemTotal: 100 kB\nMemAvailable: 50 kB\nSwapTotal: 0 kB")!.swapPercent, null));
  test("Network parses each interface without double counting", () => { const m = CinnaMetrics.parseNetDev(netText() + netText("docker0") + netText("lo")); eq(m.size, 2); eq(m.get("eth0")!.rxBytes, 1000); });
  test("Network ignores malformed/negative records", () => eq(CinnaMetrics.parseNetDev(netText("eth0", -2)).size, 0));
  test("Network rates use actual elapsed monotonic time", () => { const rate = CinnaMetrics.calculateNetworkRate({rxBytes: 1000,txBytes: 2000}, {rxBytes: 3000,txBytes: 5000}, 2); eq(rate.rx, 1000); eq(rate.tx, 1500); });
  test("Network counter reset is unavailable, not zero or a spike", () => eq(CinnaMetrics.calculateNetworkRate({rxBytes: 10,txBytes: 20}, {rxBytes: 5,txBytes: 21}, 1).rx, null));
  test("Network invalid elapsed time is rejected", () => eq(CinnaMetrics.calculateNetworkRate({rxBytes: 1,txBytes: 2}, {rxBytes: 2,txBytes: 3}, 0).rx, null));
  test("Automatic network follows the lowest-metric default route even when it is a VPN/virtual interface", () => {
    eq(CinnaMetrics.selectNetworkInterfaces([iface("eth0", true), iface("wg0", false)], [{name: "wg0",metric: 0,family: 4}, {name: "eth0",metric: 100,family: 4}], "auto").join(), "wg0");
  });
  test("Automatic network still prefers a physical interface as fallback when no default route is available", () => {
    eq(CinnaMetrics.selectNetworkInterfaces([iface("br0", false), iface("eth0", true)], [], "auto").join(), "eth0");
  });
  test("Manual network selection never silently switches interfaces", () => eq(CinnaMetrics.selectNetworkInterfaces([iface("eth0", true)], [], "iface:wlan0").length, 0));
  test("VPN/bridge can be manually selected", () => eq(CinnaMetrics.selectNetworkInterfaces([iface("wg0", false)], [], "iface:wg0").join(), "wg0"));
  test("Sum-all is explicit", () => eq(CinnaMetrics.selectNetworkInterfaces([iface("eth0", true),iface("docker0", false)], [], "sum").length, 2));
  test("Automatic selection does not prefer a disconnected physical interface", () => eq(CinnaMetrics.selectNetworkInterfaces([iface("eth0",true,"down"),iface("wlan0",true)], [], "auto").join(), "wlan0"));
  test("IPv4 default-route parser excludes non-default/reject entries", () => {
    eq(CinnaMetrics.parseDefaultRoutes("Iface Destination Gateway Flags RefCnt Use Metric Mask\neth0 00000000 0100000A 0003 0 0 100 00000000\nlo 00000000 00000000 0201 0 0 0 00000000\neth0 0000000A 00000000 0001 0 0 0 00FFFFFF", null).length, 1);
  });
  test("IPv6 default-route parser supports IPv6-only hosts", () => {
    const z = "0".repeat(32); eq(CinnaMetrics.parseDefaultRoutes(null, `${z} 00 ${z} 00 ${z} 00000064 00000000 00000000 00000003 eth0`)[0].name, "eth0");
  });
  test("Aggregation sums only selected interfaces", () => eq(CinnaMetrics.aggregateNetwork([iface("eth0",true),iface("docker0",false)],["eth0"]).rxBytesPerSecond, 100));
  const diskA = "259 2 nvme0n1p2 100 0 2000 10 50 0 1000 20 0 500 600\n7 0 loop0 1 0 1 0 0 0 0 0 0 0 0\n";
  const diskB = "259 2 nvme0n1p2 120 0 4000 20 70 0 3000 30 0 900 1000\n7 0 loop0 2 0 2 0 0 0 0 0 0 0 0\n";
  const mountInfo = "36 25 259:2 / / rw,relatime - ext4 /dev/nvme0n1p2 rw\n";
  test("Diskstats parser extracts 512-byte sector counters", () => {
    const d=CinnaMetrics.parseDiskStats(diskA).get("259:2")!;eq(d.name,"nvme0n1p2");eq(d.sectorsRead,2000);eq(d.sectorsWritten,1000);eq(d.ioTimeMs,500);
  });
  test("Root mount parser identifies the device backing slash", () => {
    const m=CinnaMetrics.parseRootMountInfo(mountInfo)!;eq(m.major,259);eq(m.minor,2);eq(m.source,"/dev/nvme0n1p2");eq(m.fsType,"ext4");
  });
  test("Disk rate uses elapsed monotonic time and 512-byte sectors", () => {
    const a=CinnaMetrics.parseDiskStats(diskA).get("259:2")!,b=CinnaMetrics.parseDiskStats(diskB).get("259:2")!;
    const rate=CinnaMetrics.calculateDiskRate(a,b,2);eq(rate.readBytesPerSecond,512000);eq(rate.writeBytesPerSecond,512000);
    eq(rate.readsPerSecond,10);eq(rate.writesPerSecond,10);eq(rate.utilizationPercent,20);
  });
  test("Short partition diskstats still expose throughput and IOPS without utilization", () => {
    const a=CinnaMetrics.parseDiskStats("8 3 sda3 100 0 2000 10 50 0 1000 20\n").get("8:3")!;
    const b=CinnaMetrics.parseDiskStats("8 3 sda3 120 0 4000 20 70 0 3000 30\n").get("8:3")!;
    assert(a);eq(a.ioTimeMs,null);const rate=CinnaMetrics.calculateDiskRate(a,b,2);
    eq(rate.readBytesPerSecond,512000);eq(rate.writeBytesPerSecond,512000);eq(rate.readsPerSecond,10);eq(rate.writesPerSecond,10);eq(rate.utilizationPercent,null);
  });
  test("Btrfs synthetic mount major minor resolves I/O by /dev source", () => {
    const stats=CinnaMetrics.parseDiskStats("8 0 sda 200 0 5000 10 100 0 3000 20 0 900 1000\n8 3 sda3 100 0 2000 10 50 0 1000 20 0 500 600\n");
    const mount=CinnaMetrics.parseRootMountInfo("36 25 0:42 / / rw,relatime - btrfs /dev/sda3 rw,ssd\n")!;
    const root=CinnaMetrics.resolveRootDiskStat(stats,mount);eq(root!.name,"sda3");
  });
  test("Root I/O resolver understands /dev symlink targets and parent fallback", () => {
    const stats=CinnaMetrics.parseDiskStats("253 0 dm-0 100 0 2000 10 50 0 1000 20 0 500 600\n8 0 sda 200 0 5000 10 100 0 3000 20 0 900 1000\n");
    const lvm={major:0,minor:43,source:"/dev/mapper/root",fsType:"ext4"};
    eq(CinnaMetrics.resolveRootDiskStat(stats,lvm,"/dev/dm-0")!.name,"dm-0");
    const part={major:0,minor:44,source:"/dev/sda3",fsType:"btrfs"};
    eq(CinnaMetrics.resolveRootDiskStat(stats,part)!.name,"sda");
  });
  test("Disk counter reset does not become a negative spike", () => {
    const a=CinnaMetrics.parseDiskStats(diskB).get("259:2")!,b=CinnaMetrics.parseDiskStats(diskA).get("259:2")!;
    eq(CinnaMetrics.calculateDiskRate(a,b,1).readBytesPerSecond,null);
  });
  test("Pseudo loop/zram devices are hidden from user-facing storage devices", () => {
    assert(!CinnaMetrics.displayableDiskDevice("loop0"));assert(!CinnaMetrics.displayableDiskDevice("zram0"));assert(CinnaMetrics.displayableDiskDevice("nvme0n1p2"));
  });
  test("Storage provider exposes root capacity and warms up I/O rates", async () => {
    const r=new Reader();r.files.set("/proc/diskstats",diskA);r.files.set("/proc/self/mountinfo",mountInfo);
    r.filesystems.set("/",{totalBytes:1000,freeBytes:250});const provider=new CinnaMetrics.StorageProvider(r);
    const first=(await provider.sample())!;eq(first.root!.totalBytes,1000);eq(first.root!.usedBytes,750);near(first.root!.usedPercent,75);
    eq(first.root!.readBytesPerSecond,null);eq(first.devices.length,1);
    r.now=2;r.files.set("/proc/diskstats",diskB);const second=(await provider.sample())!;
    eq(second.root!.deviceName,"nvme0n1p2");eq(second.root!.readBytesPerSecond,512000);eq(second.root!.writeBytesPerSecond,512000);
    eq(second.root!.readsPerSecond,10);eq(second.root!.utilizationPercent,20);
  });
  test("Storage provider hides block devices without media (ejected pendrive, empty card slot)", async () => {
    const r=new Reader();
    r.files.set("/proc/diskstats",diskA+"\n   8       0 sda 10 0 80 5 0 0 0 0 0 5 5 0 0 0 0 0 0\n 179       0 mmcblk0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n");
    r.files.set("/proc/self/mountinfo",mountInfo);r.filesystems.set("/",{totalBytes:1000,freeBytes:250});
    r.files.set("/sys/class/block/sda/size","0\n");r.files.set("/sys/class/block/mmcblk0/size","0\n");
    const provider=new CinnaMetrics.StorageProvider(r);
    let names=(await provider.sample())!.devices.map(d=>d.name);
    assert(!names.includes("sda")&&!names.includes("mmcblk0"),names.join());assert(names.includes("nvme0n1p2"),"devices without a readable size stay");
    r.now=2;r.files.set("/sys/class/block/sda/size","30318592\n");
    names=(await provider.sample())!.devices.map(d=>d.name);assert(names.includes("sda"),"inserting media shows it again");
  });
  test("Storage provider resolves ThinkCentre-like Btrfs root I/O despite synthetic mount device", async () => {
    const r=new Reader();
    r.files.set("/proc/diskstats","8 3 sda3 100 0 2000 10 50 0 1000 20 0 500 600\n");
    r.files.set("/proc/self/mountinfo","36 25 0:42 / / rw,relatime - btrfs /dev/sda3 rw,ssd\n");
    r.filesystems.set("/",{totalBytes:124554051584,freeBytes:98669445120});const provider=new CinnaMetrics.StorageProvider(r);
    const first=(await provider.sample())!;eq(first.root!.source,"/dev/sda3");eq(first.root!.deviceName,"sda3");eq(first.root!.readBytesPerSecond,null);
    r.now=5;r.files.set("/proc/diskstats","8 3 sda3 110 0 3000 20 60 0 2000 30 0 700 800\n");
    const second=(await provider.sample())!;eq(second.root!.readBytesPerSecond,102400);eq(second.root!.writeBytesPerSecond,102400);
    eq(second.root!.readsPerSecond,2);eq(second.root!.writesPerSecond,2);eq(second.root!.utilizationPercent,4);
  });
  test("Partition throughput can borrow activity from the whole disk", async () => {
    const r=new Reader();
    r.files.set("/proc/diskstats","8 0 sda 200 0 5000 10 100 0 3000 20 0 900 1000\n8 3 sda3 100 0 2000 10 50 0 1000 20\n");
    r.files.set("/proc/self/mountinfo","36 25 0:42 / / rw,relatime - btrfs /dev/sda3 rw,ssd\n");
    r.filesystems.set("/",{totalBytes:1000,freeBytes:500});const provider=new CinnaMetrics.StorageProvider(r);await provider.sample();
    r.now=5;r.files.set("/proc/diskstats","8 0 sda 220 0 7000 20 130 0 6000 30 0 1150 1300\n8 3 sda3 110 0 3000 20 60 0 2000 30\n");
    const second=(await provider.sample())!;eq(second.root!.deviceName,"sda3");eq(second.root!.readBytesPerSecond,102400);
    eq(second.root!.utilizationPercent,5);eq(second.devices.find(device=>device.name==="sda3")!.utilizationPercent,5);
  });
  test("Storage capacity still works when root I/O device is not visible in diskstats", async () => {
    const r=new Reader();r.files.set("/proc/diskstats","");r.files.set("/proc/self/mountinfo","1 0 0:42 / / rw - overlay overlay rw\n");
    r.filesystems.set("/",{totalBytes:2000,freeBytes:500});const value=await new CinnaMetrics.StorageProvider(r).sample();
    eq(value!.root!.usedBytes,1500);eq(value!.root!.deviceName,null);eq(value!.root!.readBytesPerSecond,null);
  });
  test("Network provider first sample is unavailable until second snapshot", async () => {
    const r = new Reader(); r.files.set("/proc/net/dev", netText()); r.files.set("/sys/class/net/eth0/ifindex", "2");
    const p = new CinnaMetrics.NetworkProvider(r); eq((await p.sample("iface:eth0"))!.rxBytesPerSecond, null);
    r.now = 2; r.files.set("/proc/net/dev", netText("eth0",3000,5000)); eq((await p.sample("iface:eth0"))!.rxBytesPerSecond, 1000);
  });
  // The kernel computes a counter when it is read. Cinnamon can freeze before that
  // (the file is only open) or after it (the answer waits to be handled).
  for (const when of ["before", "after"] as const) {
    async function steady(file: string, text: (now: number) => string, sample: (r: Reader) => () => Promise<number | null>): Promise<string> {
      const r = new Reader(), read = r.readText.bind(r), values: (number | null)[] = []; let freeze = 0;
      r.readText = async path => {
        if (path !== file) return read(path);
        if (when === "before") { r.now += freeze; freeze = 0; }
        const answer = text(r.now); r.now += freeze; freeze = 0;
        return answer;
      };
      const next = sample(r);
      for (const [now, pause] of [[5, 0], [10, 3], [15, 0], [20, 0]]) { r.now = now; freeze = pause; values.push(await next()); }
      return values.map(value => value === null ? "-" : Math.round(value)).join();
    }
    test(`A freeze ${when} the kernel answers does not distort network rates`, async () => {
      eq(await steady("/proc/net/dev", now => netText("eth0", now * 1000, now * 500), r => {
        r.files.set("/sys/class/net/eth0/ifindex", "2"); const p = new CinnaMetrics.NetworkProvider(r);
        return async () => (await p.sample("iface:eth0"))!.rxBytesPerSecond;
      }), "-,1000,1000,1000");
    });
    test(`A freeze ${when} the kernel answers does not distort disk activity`, async () => {
      eq(await steady("/proc/diskstats", now => `8 0 sda ${now * 10} 0 ${now * 2000} 0 0 0 0 0 0 ${now * 500} 0\n`, r => {
        r.files.set("/sys/class/block/sda/size", "1000000\n"); const p = new CinnaMetrics.StorageProvider(r);
        return async () => { const d = (await p.sample())!.devices[0]; return d.utilizationPercent === null ? null : d.readBytesPerSecond! + d.utilizationPercent; };
      }), "-,1024050,1024050,1024050");
    });
    test(`A freeze ${when} the kernel answers does not distort package power`, async () => {
      const root = "/sys/class/powercap", base = `${root}/intel-rapl:0`;
      eq(await steady(`${base}/energy_uj`, now => `${now * 10_000_000}\n`, r => {
        r.dirs.set(root, ["intel-rapl:0"]); r.dirs.set(base, []); r.files.set(`${base}/name`, "package-0\n"); r.files.set(`${base}/enabled`, "1\n");
        const p = new CinnaMetrics.PowercapProvider(r); return async () => (await p.sample())!.packagePowerWatts;
      }), "-,10,10,10");
    });
    test(`A freeze ${when} the kernel answers does not distort Intel GPU activity`, async () => {
      const card = "/sys/class/drm/card0", device = `${card}/device`;
      eq(await steady(`${card}/gt/gt0/rc6_residency_ms`, now => `${now * 400}\n`, r => {
        r.dirs.set("/sys/class/drm", ["card0"]); r.dirs.set(`${device}/hwmon`, []); r.files.set(`${device}/vendor`, "0x8086\n");
        r.files.set(`${device}/uevent`, "DRIVER=i915\nPCI_SLOT_NAME=0000:00:02.0\n");
        const p = new CinnaMetrics.GpuProvider(r); return async () => (await p.sample())!.devices[0].usagePercent;
      }), "-,60,60,60");
    });
  }
  test("A counter that is always slow is read a bounded number of times", async () => {
    const r = new Reader(); r.files.set("/slow", "7"); const read = r.readText.bind(r);
    r.readText = async path => { r.now += 0.4; return read(path); };
    const slow = await CinnaMetrics.readCounter(r, "/slow"); eq(slow.text, "7"); near(slow.time, 1); eq(r.reads.length, 3);
    eq((await CinnaMetrics.readCounter(r, "/missing")).text, null); eq(r.reads.length, 4, "a missing file is not insisted on");
  });
  test("Network interface recreation (ifindex) resets baseline", async () => {
    const r = new Reader(); r.files.set("/proc/net/dev", netText()); r.files.set("/sys/class/net/eth0/ifindex", "2");
    const p = new CinnaMetrics.NetworkProvider(r); await p.sample("iface:eth0"); r.now = 1;
    r.files.set("/proc/net/dev", netText("eth0",3000,5000)); r.files.set("/sys/class/net/eth0/ifindex", "3");
    eq((await p.sample("iface:eth0"))!.rxBytesPerSecond, null);
  });
  test("Network hot-unplug clears old baselines", async () => {
    const r = new Reader(); r.files.set("/proc/net/dev", netText()); const p = new CinnaMetrics.NetworkProvider(r);
    await p.sample("iface:eth0"); r.now = 1; r.files.set("/proc/net/dev", ""); eq((await p.sample("iface:eth0"))!.selected.length, 0);
    r.now = 2; r.files.set("/proc/net/dev", netText("eth0",300000,2000)); eq((await p.sample("iface:eth0"))!.rxBytesPerSecond, null);
  });
  test("hwmon millidegrees become degrees without losing precision", () => eq(CinnaMetrics.parseHwmonValue("temperature", "52375\n"), 52.375));
  test("hwmon empty, hex, NaN and floating-point raw files are invalid", () => { for (const v of ["", "  ", "NaN", "Infinity", "0x100", "12.4"]) eq(CinnaMetrics.parseHwmonValue("temperature",v), null); });
  test("hwmon sanity bounds reject sentinels, not hot operating temperatures", () => { eq(CinnaMetrics.parseHwmonValue("temperature","2147483647"),null); eq(CinnaMetrics.parseHwmonValue("temperature","-274000"),null); eq(CinnaMetrics.parseHwmonValue("temperature","125000"),125); });
  test("Zero and negative temperatures can be legitimate", () => { eq(CinnaMetrics.parseHwmonValue("temperature","0"),0); eq(CinnaMetrics.parseHwmonValue("temperature","-10000"),-10); });
  test("hwmon limits of 0 mean 'not provided' (dell_ddv high=0)", () => { eq(CinnaMetrics.hwmonLimit("temperature","0"),undefined); eq(CinnaMetrics.hwmonLimit("temperature",null),undefined); eq(CinnaMetrics.hwmonLimit("temperature","100000"),100); });
  test("Filesystem usage follows df: reserved blocks are neither used nor available", () => {
    const u=CinnaMetrics.filesystemUsage({totalBytes:1000,freeBytes:250,usedBytes:700});eq(u.used,700);near(u.percent!,700/950*100);
    const legacy=CinnaMetrics.filesystemUsage({totalBytes:1000,freeBytes:250});eq(legacy.used,750);near(legacy.percent!,75);
    eq(CinnaMetrics.filesystemUsage(null).percent,null);eq(CinnaMetrics.filesystemUsage({totalBytes:0,freeBytes:0}).percent,null);
  });
  test("Byte formatting never rounds up to 1024 of a smaller unit", () => {
    eq(CinnaMetrics.formatBytes(1023.6*1024**3),"1.00 TiB");eq(CinnaMetrics.formatRate(1023.7),"1.00 KiB/s");eq(CinnaMetrics.formatRate(1023.4),"1023 B/s");eq(CinnaMetrics.formatBytes(1023*1024**3),"1023 GiB");
  });
  test("Fan stop is 0 RPM; negative RPM is invalid", () => { eq(CinnaMetrics.parseHwmonValue("fan","0"),0); eq(CinnaMetrics.parseHwmonValue("fan","-1"),null); });
  test("hwmon discovery accepts inputs, never threshold/label files", () => { eq(CinnaMetrics.sensorIndexFromInputName("temp3_input")!.index,3); eq(CinnaMetrics.sensorIndexFromInputName("temp3_max"),null); });
  test("CPU auto selection never falls back to NVMe/GPU/Wi-Fi/ACPI", () => {
    for (const chip of ["nvme","amdgpu","iwlwifi_1_8","acpitz_0","spd5118"]) eq(CinnaMetrics.pickPrimaryTemperature([reading(50,"ok",sensor(chip,chip))]),null);
  });
  test("Average CPU temperature falls back to the only recognized CPU reading", () => {
    eq(CinnaMetrics.cpuAverageTemperature([reading(52,"ok",sensor("pkg","coretemp","Package id 0"))]),52);
    eq(CinnaMetrics.cpuAverageTemperature([reading(61,"ok",sensor("amd","k10temp","Tdie"))]),61);
    eq(CinnaMetrics.cpuAverageTemperature([reading(40,"ok",sensor("nvme","nvme","Composite"))]),null);
  });
  test("Average CPU temperature prefers per-core readings over package temperature", () => {
    const values=[reading(60,"ok",sensor("pkg","coretemp","Package id 0")),reading(40,"ok",sensor("c0","coretemp","Core 0")),reading(44,"ok",sensor("c1","coretemp","Core 1"))];
    eq(CinnaMetrics.cpuAverageTemperature(values),42);
  });
  test("CPU package preferred over individual cores", () => eq(CinnaMetrics.pickPrimaryTemperature([reading(80,"ok",sensor("core","coretemp","Core 0")),reading(50)])!.sensor.id,"cpu"));
  test("AMD Tdie preferred over offset-bearing Tctl", () => eq(CinnaMetrics.pickPrimaryTemperature([reading(80,"ok",sensor("ctl","k10temp","Tctl")),reading(65,"ok",sensor("die","k10temp","Tdie"))])!.sensor.id,"die"));
  test("Hottest matching CPU package selected on multisocket systems", () => eq(CinnaMetrics.pickPrimaryTemperature([reading(50),reading(60,"ok",sensor("package1"))])!.sensor.id,"package1"));
  test("Manual temperature source is honored, including faults", () => { eq(CinnaMetrics.pickPrimaryTemperature([reading(null,"fault")],"cpu")!.status,"fault"); eq(CinnaMetrics.pickPrimaryTemperature([reading()],"missing"),null); });
  test("CPU thermal control thresholds are not current die temperature", () => eq(CinnaMetrics.pickPrimaryTemperature([reading(100,"ok",sensor("jmax","peci_cputemp","Tjmax"))]),null));
  test("hwmon provider discovers temps and valid stopped fans", async () => {
    const r=hwReader(); const hw=await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample();
    eq(hw.sensors.length,2); eq(hw.sensors.find(x=>x.sensor.kind==="temperature")!.value,51); eq(hw.sensors.find(x=>x.sensor.kind==="fan")!.value,0);
  });
  test("hwmon discovery is not repeated every sample", async () => { const r=hwReader(), p=new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()); await p.sample(); const before=r.lists; r.now=1; await p.sample(); eq(r.lists,before); r.now=61; await p.sample(); assert(r.lists>before); });
  test("hwmon manual rescan is deferred to sampling", async () => { const r=hwReader(), p=new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()); await p.sample(); const before=r.lists; p.requestRescan(); eq(r.lists,before); await p.sample(); assert(r.lists>before); });
  test("hwmon fault flag prevents trusting numeric input", async () => { const r=hwReader(); addHwFile(r,"temp1_fault","1"); const s=(await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample()).sensors.find(x=>x.sensor.kind==="temperature")!; eq(s.status,"fault"); eq(s.value,null); });
  test("hwmon disabled sensor is not read or reported as zero", async () => { const r=hwReader(); addHwFile(r,"temp1_enable","0"); const s=(await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample()).sensors.find(x=>x.sensor.kind==="temperature")!; eq(s.status,"disabled"); assert(!r.reads.includes(`${hwbase}/temp1_input`)); });
  test("hwmon unreadable fault flag does not imply healthy", async () => { const r=hwReader(); addHwFile(r,"temp1_fault",""); const s=(await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample()).sensors.find(x=>x.sensor.kind==="temperature")!; eq(s.status,"unavailable"); });
  test("hwmon alarm keeps real reading, without clamping to thresholds", async () => { const r=hwReader(); addHwFile(r,"temp1_crit_alarm","1"); addHwFile(r,"temp1_crit","50000"); const s=(await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample()).sensors.find(x=>x.sensor.kind==="temperature")!; eq(s.value,51); eq(s.alarm,true); eq(s.sensor.critical,50); });
  test("hwmon missing read stays visible as N/A, then recovers", async () => { const r=hwReader(), p=new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()); await p.sample(); r.files.delete(`${hwbase}/temp1_input`); eq((await p.sample()).sensors.find(x=>x.sensor.kind==="temperature")!.status,"unavailable"); r.files.set(`${hwbase}/temp1_input`,"52000"); eq((await p.sample()).sensors.find(x=>x.sensor.kind==="temperature")!.value,52); });
  test("hwmon empty file is invalid, not a 0-degree sensor", async () => { const r=hwReader(); r.files.set(`${hwbase}/temp1_input`,""); eq((await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample()).sensors.find(x=>x.sensor.kind==="temperature")!.status,"invalid"); });
  test("ThinkCentre M80q Gen4 hwmon fixture is classified without model-specific code", async () => {
    const r=thinkCentreHwReader(), hw=await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample();
    eq(hw.sensors.length,20);
    const primary=CinnaMetrics.pickPrimaryTemperature(hw.sensors,"auto");
    eq(primary!.sensor.group,"coretemp"); eq(primary!.sensor.label,"Package id 0"); near(primary!.value,46);
    near(CinnaMetrics.cpuAverageTemperature(hw.sensors),44);
    const dimm=hw.sensors.find(x=>x.sensor.group==="spd5118")!; near(dimm.value,46.25); eq(dimm.sensor.max,55); eq(dimm.sensor.critical,85);
    const composite=hw.sensors.find(x=>x.sensor.group==="nvme"&&x.sensor.label==="Composite")!; eq(composite.sensor.max,82.8); eq(composite.sensor.critical,84.8);
    const nvmeSensor=hw.sensors.find(x=>x.sensor.group==="nvme"&&x.sensor.label==="Sensor 1")!; eq(nvmeSensor.sensor.max,undefined);
  });
  test("Gettext localizes fallback hwmon labels while preserving real labels", () => {
    MockNative.gettextLocale="pt_BR"; const i18n=new CinnaMetrics.I18n();
    eq(i18n.sensorLabel("temp1"),"Temperatura"); eq(i18n.sensorLabel("temp2"),"Temperatura 2");
    eq(i18n.sensorLabel("fan2"),"Ventoinha 2");
    MockNative.gettextLocale="en"; eq(i18n.sensorLabel("temp1"),"Temperature"); eq(i18n.sensorLabel("Composite"),"Composite");
    MockNative.gettextLocale="pt_BR";
  });
  test("hwmon sensor IDs survive hwmonN renumbering", async () => {
    const r=hwReader(), p=new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()); const old=(await p.sample()).sensors.map(x=>x.sensor.id).join();
    const next="/sys/class/hwmon/hwmon7"; r.dirs.set("/sys/class/hwmon",["hwmon7"]); r.dirs.set(next,r.dirs.get(hwbase)!);
    for (const [path,value] of Array.from(r.files)) if(path.startsWith(hwbase)) r.files.set(path.replace(hwbase,next),value);
    r.links.set(next,"/sys/devices/platform/coretemp.0/hwmon/hwmon7"); p.requestRescan(); eq((await p.sample()).sensors.map(x=>x.sensor.id).join(),old);
  });
  test("Duplicate chip names on different devices have separate stable IDs", () => assert(CinnaMetrics.hwmonSensorId("nvme","/sys/devices/nvme0","temp1")!==CinnaMetrics.hwmonSensorId("nvme","/sys/devices/nvme1","temp1")));
  test("Formatting uses explicit binary byte units", () => eq(CinnaMetrics.formatRate(1024),"1.00 KiB/s"));
  test("Fixed decimal GB is independently available", () => eq(CinnaMetrics.formatFixedDecimalBytes(8_000_000_000,"gb",2),"8.00 GB"));
  test("Bit-rate formatting multiplies by 8 and uses decimal prefixes", () => eq(CinnaMetrics.formatRate(125000,"bits"),"1.00 Mbit/s"));
  test("Fahrenheit is converted only for display", () => eq(CinnaMetrics.formatTemperature(0,"fahrenheit"),"32 \u00b0F"));
  test("Unavailable, NaN and infinity are not fake zero values", () => { eq(CinnaMetrics.formatBytes(NaN),"--"); eq(CinnaMetrics.formatPercent(Infinity),"--%"); eq(CinnaMetrics.formatRate(null),"--"); });
  test("Panel manual missing temperature displays --", () => assert(CinnaMetrics.formatPanel(snapshot(),{...opts,temperatureSensor:"missing"}).includes("TEMP --")));
  test("Panel stays identifiable when all metrics are disabled", () => eq(CinnaMetrics.formatPanel(snapshot(),{...opts,showCpu:false,showMemory:false,showNetwork:false,showTemperature:false}),"CinnaMetrics"));
  test("Gettext follows the desktop locale and keeps raw hardware chip names", () => {
    const i18n=new CinnaMetrics.I18n(); MockNative.gettextLocale="en"; eq(i18n.text("logical"),"Logical CPUs");
    MockNative.gettextLocale="pt_BR"; assert(i18n.group("spd5118").includes("spd5118")); eq(i18n.text("logical"),"CPUs lógicas");
  });
  test("Published UUID uses Cinnamon's installed translation catalog without runtime writes", () => {
    MockNative.gettextLocale="pt_BR"; MockNative.translationCopies=[];
    CinnaMetrics.configureTranslations("cinnametrics@mykesarria");
    eq(MockNative.gettextDomain,"cinnametrics@mykesarria");
    assert(MockNative.gettextDir.endsWith("/.local/share/locale"));
    eq(MockNative.translationCopies.length,0);
    eq(new CinnaMetrics.I18n().text("logical"),"CPUs lógicas");
  });
  test("Gettext pluralization uses the catalog instead of hand-built singular/plural text", () => {
    MockNative.gettextLocale="pt_BR";const i18n=new CinnaMetrics.I18n();
    eq(i18n.plural("… +%d panel metric","… +%d panel metrics",1),"… +1 métrica no painel");
    eq(i18n.plural("… +%d panel metric","… +%d panel metrics",3),"… +3 métricas no painel");
    MockNative.gettextLocale="en";eq(i18n.plural("… +%d panel metric","… +%d panel metrics",3),"… +3 panel metrics");
    MockNative.gettextLocale="pt_BR";
  });
  test("pt_BR popup has no English section or expandable-list labels", () => {
    MockNative.gettextLocale="pt_BR";const m=menu();m.receive(snapshot(),opts);m.toggle();const internal=m as any;
    eq(internal.headers.get("processor").label.get_text(),"PROCESSADOR");
    eq(internal.headers.get("memory").label.get_text(),"MEMÓRIA");
    eq(internal.headers.get("storage").label.get_text(),"ARMAZENAMENTO");
    eq(internal.headers.get("network").label.get_text(),"REDE");
    eq(internal.headers.get("hardware").label.get_text(),"SENSORES DE HARDWARE");
    eq(internal.groups.get("temperatures").item.label.get_text(),"Outras temperaturas de CPU");
    eq(internal.groups.get("cpu-details").item.label.get_text(),"Mais leituras de CPU");
    eq(internal.groups.get("memory-details").item.label.get_text(),"Mais leituras de memória");
    assert(internal.groups.get("cores").item.label.get_text().startsWith("CPUs lógicas"));
    m.destroy();
  });

  function menu(): CinnaMetrics.MetricsMenu { return new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{}); }
  test("Popup receives snapshots without opening automatically", () => { const m=menu(); m.receive(snapshot(),opts); eq(m.menu.isOpen,false); m.destroy(); });
  test("Popup keeps monitoring metrics scrollable above a fixed footer bar", () => {
    const m=menu(),content=(m as any).content,footer=(m as any).footer,scroll=content.actor;
    eq(m.menu.items.length,2);eq(m.menu.items[0],content);eq(m.menu.items[1],footer);
    eq(scroll.policy.join(),[imports.gi.St.PolicyType.NEVER,imports.gi.St.PolicyType.AUTOMATIC].join());
    eq(scroll.clip_to_allocation,true);eq(scroll._delegate,content);
    assert(!content.items.includes((m as any).rescanItem));
    assert(footer.items.includes((m as any).rescanItem));
    eq(footer.items[footer.items.length-1],(m as any).configureItem);
    m.receive(snapshot(),opts);m.toggle();
    (m as any).groups.get("cores").item.menu.open();
    const actors=MockNative.actors;
    m.receive(snapshot(60),opts);eq(MockNative.actors,actors);
    (m as any).configureItem.activate(mouseEvent());eq(m.menu.isOpen,false);
    m.destroy();assert(scroll.destroyed);
  });
  test("Popup viewport adapts discreetly to display resolution, footer height and UI scale on each open", () => {
    const m=menu(),scroll=(m as any).content.actor;
    // 720 physical pixels minus a 32-pixel panel; theme padding is outside the viewport.
    m.menu.actor.maxHeight=688;m.menu.actor.verticalInsets=16;
    m.menu.box={get_theme_node:()=>({adjust_for_height:(height:number)=>height-8})};
    const oldScale=global.ui_scale;
    try {
      // HD (available=664, footer=68): target total 412 -> scroll 344px
      global.ui_scale=1;m.toggle();eq(scroll.style,"max-height: 344px;");m.toggle();
      // FHD (available=1024, footer=68): target total 635 -> scroll 567px
      m.menu.actor.maxHeight=1048;m.toggle();eq(scroll.style,"max-height: 567px;");m.toggle();
      // HiDPI 2x on HD (available=332, footer=68): clamped to fit screen (332 - 68 - 8 = 256px)
      global.ui_scale=2;m.menu.actor.maxHeight=688;
      m.toggle();eq(scroll.style,"max-height: 256px;");m.toggle();
    } finally { global.ui_scale=oldScale;m.destroy(); }
  });
  test("Scrolling over nested battery readings reaches the main viewport without extra gutters", () => {
    const s:any=snapshot();
    s.battery={batteries:[{id:"BAT0",name:"BAT0",model:"DELL 9HKT537",status:"Charging",capacityPercent:14,
      capabilities:["capacity","status"]}]};
    const m=menu();m.receive(s,opts);m.toggle();
    const internal=m as any,viewport=internal.content.actor;
    const batteries=internal.groups.get("battery-devices").item.menu;
    const battery=internal.groups.get("battery:BAT0").item.menu;
    batteries.open();battery.open();
    eq(viewport.overlay_scrollbars,true);
    for (const group of internal.groups.values()) {
      eq(group.item.menu.actor.mouse_scrolling,false);
      eq(group.item.menu._needsScrollbar(),false);
      eq(group.item.menu.actor.vscrollbar_policy,imports.gi.St.PolicyType.NEVER);
    }
    const row=internal.rows.get("battery:BAT0:capacity").item.actor;
    eq(MockNative.scrollAt(row,120),viewport);eq(viewport.scrollValue,120);
    eq(MockNative.scrollAt(row,-2.5),viewport);eq(viewport.scrollValue,117.5);
    eq(battery.actor.scrollValue,0);eq(batteries.actor.scrollValue,0);
    viewport.get_vscroll_bar().emit("scroll-start");eq(m.menu.passEvents,true);
    viewport.get_vscroll_bar().emit("scroll-stop");eq(m.menu.passEvents,false);
    const actors=MockNative.actors;m.receive(s,opts);eq(MockNative.actors,actors);
    assert(battery.isOpen);eq(viewport.scrollValue,117.5);m.destroy();
  });
  test("Popup exposes root storage capacity and I/O without rebuilding", () => {
    const m=menu();m.receive(snapshot(50),opts);m.toggle();const internal=m as any;
    eq(internal.rows.get("storage-usage").value.get_text(),"50%");
    assert(internal.rows.get("storage-free").value.get_text().includes("256"));
    assert(internal.rows.get("storage-read").value.get_text().includes("KiB/s"));
    assert(internal.rows.get("storage-read-iops").value.get_text().includes("IOPS"));
    const submenu=internal.groups.get("storage-details").item.menu;submenu.open();const before=MockNative.actors;
    m.receive(snapshot(75),opts);assert(m.menu.isOpen&&submenu.isOpen);eq(MockNative.actors,before);m.destroy();
  });
  test("100 refreshes preserve the active submenu branch, actors and scroll state", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle(); const internal=m as any;
    const hardware=internal.groups.get("hardware-devices").item.menu; hardware.open(); hardware.scroll=123;
    const group=internal.groups.get("hw:coretemp:device").item.menu; group.open(); group.scroll=77;
    const row=internal.rows.get("sensor:cpu"); const actors=MockNative.actors, destroyed=MockNative.destroyed, cleared=MockNative.removeAll;
    for(let i=0;i<100;i++) m.receive(snapshot(51+i/100),opts);
    eq(m.menu.isOpen,true); eq(hardware.isOpen,true); eq(group.isOpen,true); eq(group.scroll,77); eq(hardware.scroll,123);
    eq(MockNative.actors,actors); eq(MockNative.destroyed,destroyed); eq(MockNative.removeAll,cleared); eq(internal.rows.get("sensor:cpu"),row);
    assert(row.value.get_text().startsWith("52 ")); m.destroy();
  });
  test("Sensor disappearance marks N/A without removing an open submenu", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle(); const row=(m as any).rows.get("sensor:cpu");
    const group=(m as any).groups.get("hw:coretemp:device").item.menu; group.open(); m.receive(snapshot(30,[]),opts);
    eq(group.isOpen,true); eq(row.value.get_text(),"N/D"); eq(row.item.actor.visible,true); m.destroy();
  });
  test("Hotplug adds no actors until the user's next open action", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle(); const n=MockNative.actors;
    m.receive(snapshot(50,[reading(),reading(40,"ok",sensor("ssd","nvme","Composite"))]),opts); eq(MockNative.actors,n);
    m.toggle(); m.toggle(); assert((m as any).rows.has("sensor:ssd")); m.destroy();
  });
  test("Repeated hotplug churn prunes stale dynamic popup actors", () => {
    const m=menu();let firstGroups=0,firstRows=0;
    for(let i=0;i<40;i++){
      const s:any=snapshot();const n=iface(`vpn${i}`,false);s.network=CinnaMetrics.aggregateNetwork([n],[n.name]);
      m.receive(s,opts);m.toggle();
      if(i===0){firstGroups=(m as any).groups.size;firstRows=(m as any).rows.size;}
      m.toggle();
    }
    assert(!(m as any).groups.has("net:vpn0"));assert((m as any).groups.has("net:vpn39"));
    assert((m as any).groups.size<=firstGroups);assert((m as any).rows.size<=firstRows);m.destroy();
  });
  test("Global precision profile updates popup temperatures and percentages without changing technical rates", () => {
    const m=menu(),s=snapshot(42.14,[reading(42.14)]);
    m.receive(s,{...opts,precisionProfile:"clean"});m.toggle();const rows=(m as any).rows;
    eq(rows.get("cpu").value.get_text(),"42%");eq(rows.get("cpu-temp-average").value.get_text(),"42 °C");
    const rate=rows.get("rx").value.get_text();
    m.receive(s,{...opts,precisionProfile:"high"});
    eq(rows.get("cpu").value.get_text(),"42.14%");eq(rows.get("cpu-temp-average").value.get_text(),"42.14 °C");eq(rows.get("rx").value.get_text(),rate);m.destroy();
  });
  test("Settings/units can change while submenus remain open", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle(); (m as any).coreMenu.open();
    m.receive(snapshot(),{...opts,temperatureUnit:"fahrenheit"}); eq((m as any).coreMenu.isOpen,true);
    assert((m as any).rows.get("sensor:cpu").value.get_text().includes("122 ")); m.destroy();
  });
  test("Popup closes only on explicit toggle or native dismissal", () => { const m=menu(); m.receive(snapshot(),opts); m.toggle(); m.menu.close(false); m.receive(snapshot(60),opts); eq(m.menu.isOpen,false); m.toggle(); eq(m.menu.isOpen,true); m.toggle(); eq(m.menu.isOpen,false); m.destroy(); });
  test("Opening a sibling submenu collapses the previous expanded list", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle(); const details=(m as any).cpuDetails, cores=(m as any).coreMenu;
    details.open(); assert(details.isOpen); cores.open(); eq(details.isOpen,false); eq(cores.isOpen,true); m.destroy();
  });
  test("Opening an expandable list in another section collapses the previous section", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle();
    const cpu=(m as any).cpuDetails, memory=(m as any).groups.get("memory-details").item.menu;
    cpu.open(); assert(cpu.isOpen); memory.open();
    eq(cpu.isOpen,false); eq(memory.isOpen,true); m.destroy();
  });
  test("Global accordion preserves the ancestor chain of a nested submenu", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle();
    const cpu=(m as any).cpuDetails; const hardware=(m as any).groups.get("hardware-devices").item.menu;
    const chip=(m as any).groups.get("hw:coretemp:device").item.menu;
    cpu.open(); hardware.open(); eq(cpu.isOpen,false); assert(hardware.isOpen);
    chip.open(); assert(hardware.isOpen); assert(chip.isOpen); m.destroy();
  });
  test("Dismissed popup returns with expandable lists collapsed", () => {
    const m=menu(); m.receive(snapshot(),opts); m.toggle(); (m as any).cpuDetails.open(); assert((m as any).cpuDetails.isOpen);
    m.menu.close(false); eq((m as any).cpuDetails.isOpen,false); m.toggle(); eq((m as any).cpuDetails.isOpen,false); m.destroy();
  });
  test("Teardown closes nested menus before destroying their actors", () => { const m=menu(); m.receive(snapshot(),opts); m.toggle(); (m as any).coreMenu.open(); (m as any).groups.get("hw:coretemp:device").item.menu.open(); m.destroy(); const count=MockNative.destroyed; m.destroy(); eq(MockNative.destroyed,count); m.receive(snapshot(),opts); m.toggle(); });

  class Host implements CinnaMetrics.TimerHost {
    time=0; id=0; lastDelay=0; scheduled=new Map<number,()=>void>();
    now(): number { return this.time; }
    schedule(ms: number, callback:()=>void): number { this.lastDelay=ms;const id=++this.id;this.scheduled.set(id,callback);return id; }
    cancel(id:number):void { this.scheduled.delete(id); }
    run(): void { const entry=this.scheduled.entries().next().value as [number,()=>void] | undefined; assert(entry); this.scheduled.delete(entry[0]); entry[1](); }
  }
  test("Sampling loop never overlaps asynchronous reads", async () => {
    const host=new Host(); let resolve!: (v:number)=>void; let reads=0, consumed=0;
    const loop=new CinnaMetrics.SamplingLoop(host,()=>{ reads++;return new Promise<number>(r=>{resolve=r;}); },()=>{consumed++;},error=>{throw error;});
    loop.start(); loop.setInterval(2); loop.start(); eq(reads,1); eq(host.scheduled.size,0);
    resolve(1); await flush(); eq(consumed,1); eq(host.scheduled.size,1); loop.stop(); eq(host.scheduled.size,0);
  });
  test("Sampling loop performs an immediate sample plus one fast startup baseline without changing steady cadence", async () => {
    const host=new Host(); let reads=0, consumed=0;
    const loop=new CinnaMetrics.SamplingLoop(host,async()=>++reads,()=>{consumed++;},error=>{throw error;});
    loop.start(5,300); eq(reads,1); await flush(); eq(consumed,1); eq(host.lastDelay,300); eq(host.scheduled.size,1);
    host.run(); await flush(); eq(reads,2); eq(consumed,2); eq(host.lastDelay,5000); eq(host.scheduled.size,1);
    loop.stop();
  });
  test("Late async completion after removal cannot touch UI", async () => {
    const host=new Host(); let resolve!: (v:number)=>void; let consumed=0;
    const loop=new CinnaMetrics.SamplingLoop(host,()=>new Promise<number>(r=>{resolve=r;}),()=>{consumed++;},()=>{});
    loop.start(); loop.stop(); resolve(1); await flush(); eq(consumed,0); eq(host.scheduled.size,0);
  });
  test("Sampling loop recovers after an exception without duplicate timers", async () => {
    const host=new Host(); let errors=0; const loop=new CinnaMetrics.SamplingLoop(host,async()=>{throw new Error("fixture");},()=>{},()=>{errors++;});
    loop.start(); await flush(); eq(errors,1); eq(host.scheduled.size,1); loop.stop();
  });
  test("Sampling defers starting and publishing while the compositor is busy", async () => {
    const host = new Host();
    let busy = true, reads = 0, consumed = 0;
    let resolve!: (value: number) => void;
    const loop = new CinnaMetrics.SamplingLoop(host, () => {
      reads++;
      return new Promise<number>(done => { resolve = done; });
    }, () => { consumed++; }, error => { throw error; }, () => busy);
    loop.start(5);
    eq(reads, 0); eq(host.scheduled.size, 1);
    host.run();
    eq(reads, 0); eq(host.scheduled.size, 1);
    busy = false;
    host.run();
    eq(reads, 1); eq(host.scheduled.size, 0);
    busy = true;
    resolve(1);
    await flush();
    eq(consumed, 0); eq(host.scheduled.size, 1);
    loop.setInterval(4);
    eq(host.scheduled.size, 1);
    busy = false;
    host.run();
    eq(consumed, 1); eq(host.lastDelay, 4000); eq(host.scheduled.size, 1);
    host.run();
    busy = true;
    resolve(2);
    await flush();
    loop.stop();
    eq(consumed, 1); eq(host.scheduled.size, 0);
    busy = false;
    loop.start(4);
    eq(reads, 3);
    loop.stop();
    resolve(3);
    await flush();
    eq(consumed, 1); eq(host.scheduled.size, 0);
  });
  test("Sampling loop applies backpressure after an overrun instead of a 100 ms catch-up", async () => {
    const host=new Host();let resolve!: (v:number)=>void;
    const loop=new CinnaMetrics.SamplingLoop(host,()=>new Promise<number>(r=>{resolve=r;}),()=>{},error=>{throw error;});
    loop.start(5);host.time=6000;resolve(1);await flush();eq(host.lastDelay,5000);eq(host.scheduled.size,1);loop.stop();
  });
  test("GIO async reader reads text and releases its timeout", async () => { const r=new CinnaMetrics.FileReader(); MockNative.gio.set("/test","abc"); const n=MockNative.timers.size; eq(await r.readText("/test"),"abc"); eq(MockNative.timers.size,n); r.dispose(); });
  test("GIO readLink returns null for ordinary block nodes without asking for a symlink target", async () => {
    const reader = new CinnaMetrics.FileReader();
    const value = await reader.readLink("/dev/cinnametrics-not-a-link"); await flush(); eq(value, null); reader.dispose();
  });
  test("GIO filesystem query returns total/free without shell commands", async () => {
    const r=new CinnaMetrics.FileReader();MockNative.filesystems.set("/",{totalBytes:4096,freeBytes:1024});
    const info=await r.queryFilesystem("/");eq(info!.totalBytes,4096);eq(info!.freeBytes,1024);r.dispose();
  });
  test("GIO filesystem query reports df-style used blocks when available", async () => {
    const r=new CinnaMetrics.FileReader();MockNative.filesystems.set("/used",{totalBytes:4096,freeBytes:1024,usedBytes:2800});
    const info=await r.queryFilesystem("/used");eq(info!.usedBytes,2800);r.dispose();
  });
  test("GIO missing files are quiet and represented as unavailable", async () => { const r=new CinnaMetrics.FileReader(); const n=MockNative.logs.length; eq(await r.readText("/missing"),null); eq(MockNative.logs.length,n); r.dispose(); });
  test("GIO requests for the same file are deduplicated", async () => { const r=new CinnaMetrics.FileReader(); MockNative.gio.set("/dedup","x"); const before=MockNative.reads; const a=r.readText("/dedup"),b=r.readText("/dedup"); eq(a,b); await a; eq(MockNative.reads,before+1); r.dispose(); });
  test("GIO backpressure queues sensor-heavy bursts without dropping reads", async () => {
    const r=new CinnaMetrics.FileReader(),paths=Array.from({length:40},(_,i)=>`/burst/${i}`);
    for(let i=0;i<paths.length;i++)MockNative.gio.set(paths[i],String(i));
    const before=MockNative.reads,values=await Promise.all(paths.map(path=>r.readText(path)));
    eq(values.filter((v:string|null)=>v!==null).length,40);eq(MockNative.reads,before+40);r.dispose();
  });
  /** The reader's deadline: the callback runs until it asks to be removed. */
  const deadline=():{tick:()=>boolean;expire:()=>void}=>{
    const entry=Array.from(MockNative.timers.entries()).find((v:any)=>v[1].ms===500||v[1].ms===2500) as any;assert(entry);
    const tick=():boolean=>{const again=entry[1].fn()===true;if(!again)MockNative.timers.delete(entry[0]);return again;};
    return {tick,expire:()=>{let n=1;while(tick())n++;assert(n<=10);}};
  };
  test("A stalled Cinnamon main loop does not blame, or quarantine, the file being read", async () => {
    // Seen on a theme change: Cinnamon froze for seconds, the deadline of a finished
    // /proc/stat read ran first, and CPU usage was N/A for the next minute.
    const r=new CinnaMetrics.FileReader();MockNative.gio.set("/proc/stall-test","ok");
    const p=r.readText("/proc/stall-test");eq(deadline().tick(),true,"one late dispatch is not a hung read");eq(await p,"ok");
    eq(await r.readText("/proc/stall-test"),"ok","still readable right away");r.dispose();
  });
  test("GIO timeout releases a worker so one stalled driver cannot starve the queue", async () => {
    const r=new CinnaMetrics.FileReader(),stalled=Array.from({length:12},(_,i)=>`/stall/${i}`);
    for(const path of stalled){MockNative.gio.set(path,"stalled");MockNative.stalls.add(path);}
    MockNative.gio.set("/after-stall","ok");
    const blocked=stalled.map(path=>r.readText(path)),normal=r.readText("/after-stall");
    deadline().expire();await flush();eq(await normal,"ok");
    r.dispose();for(const path of stalled)MockNative.stalls.delete(path);await Promise.all(blocked);
  });
  test("GIO reader cancellation prevents late result consumption", async () => { const r=new CinnaMetrics.FileReader(); MockNative.gio.set("/late","late"); const pending=r.readText("/late"); r.dispose(); eq(await pending,null); await flush(); eq(await r.readText("/late"),null); });
  test("GIO timeout yields N/A and backs off a blocked path", async () => {
    const r=new CinnaMetrics.FileReader(); MockNative.gio.set("/slow","x"); MockNative.stalls.add("/slow"); const p=r.readText("/slow");
    deadline().expire(); eq(await p,null); await flush();
    const before=MockNative.reads; eq(await r.readText("/slow"),null); eq(MockNative.reads,before); MockNative.stalls.delete("/slow"); r.dispose();
  });
  test("GIO directory enumerators are closed after discovery", async () => { const r=new CinnaMetrics.FileReader(); MockNative.dirs.set("/dir",["b","a"]); eq((await r.listFileNames("/dir")).join(),"a,b"); eq(MockNative.enumerators,0); r.dispose(); });
  test("External command timeout force-exits the subprocess before releasing the worker", async () => {
    MockNative.programs.add("nvidia-smi");MockNative.commandStalls.add("nvidia-smi");
    const before=MockNative.forcedProcesses,r=new CinnaMetrics.FileReader();const pending=r.runCommand!(["nvidia-smi","--query"]);
    deadline().expire();eq(await pending,null);eq(MockNative.forcedProcesses,before+1);
    MockNative.commandStalls.delete("nvidia-smi");MockNative.programs.delete("nvidia-smi");r.dispose();
  });
  test("Disposing FileReader force-exits an in-flight external helper", async () => {
    MockNative.programs.add("helper");MockNative.commandStalls.add("helper");
    const before=MockNative.forcedProcesses,r=new CinnaMetrics.FileReader();const pending=r.runCommand!(["helper"]);
    r.dispose();eq(await pending,null);eq(MockNative.forcedProcesses,before+1);
    MockNative.commandStalls.delete("helper");MockNative.programs.delete("helper");
  });
  test("Missing optional command is cached without spawning a process", async () => {
    const before=MockNative.processes,r=new CinnaMetrics.FileReader();eq(await r.runCommand!(["definitely-missing"]),null);
    eq(await r.runCommand!(["definitely-missing"]),null);eq(MockNative.processes,before);r.dispose();
  });
  test("SensorManager isolates one failing provider", async () => {
    const r=hwReader(); r.files.set("/proc/meminfo",memText);
    r.readText=async path=>{if(path==="/proc/stat")throw new Error("fixture");return r.files.get(path)??null;};
    const manager=new CinnaMetrics.SensorManager(r); const s=await manager.sample(); eq(s.cpu,null); assert(s.memory); eq(s.hardware.sensors.length,2); assert(s.errors.includes("cpu")); manager.dispose();
  });
  test("Full compiled applet smoke: bindings, async sample, menu and disposal", async () => {
    MockNative.gio.set("/proc/stat",cpuA); MockNative.gio.set("/proc/meminfo",memText); MockNative.gio.set("/proc/net/dev",netText());
    MockNative.gio.set("/sys/class/net/eth0/operstate","up"); MockNative.gio.set("/sys/class/net/eth0/ifindex","2");
    MockNative.dirs.set("/sys/class/hwmon",[]);
    const applet=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,1); await flush();
    assert((applet as any).panelView.actor.accessible_name.includes("RAM 75%")); const reads=MockNative.reads;
    applet.on_applet_clicked(); applet.on_applet_clicked(); applet.on_applet_clicked(); await flush(); eq(MockNative.reads,reads,"Opening menu must not read sensors");
    (applet as any).receive((applet as any).latestSnapshot); const writes=MockNative.settingsWrites; (applet as any).receive((applet as any).latestSnapshot); eq(MockNative.settingsWrites,writes);
    applet.on_applet_removed_from_panel(); applet.on_applet_removed_from_panel(); await flush();
    eq(MockNative.timers.size,0); eq(MockNative.enumerators,0); eq(MockNative.logs.length,0);
  });
  const appearance = CinnaMetrics.DEFAULT_APPEARANCE;
  const systemAppearance: CinnaMetrics.AppearanceOptions = { ...appearance, iconSource: "system" };
  function iconService(callback = (): void => {}): CinnaMetrics.IconService {
    return new CinnaMetrics.IconService(MockNative.appletPath, callback);
  }
  function choice(kind: CinnaMetrics.IconKind, options = appearance, available: readonly string[] = [], exists = true): CinnaMetrics.IconChoice {
    return CinnaMetrics.chooseIcon(kind, options, "/applet", name => available.includes(name), () => exists);
  }
  test("Bundled icons do not depend on the installed icon theme", () => {
    let queries=0;
    const c=CinnaMetrics.chooseIcon("cpu",appearance,"/app",()=>{queries++;return true;},()=>true);
    assert(c.type==="file" && c.path==="/app/icons/cpu-symbolic.svg"); eq(queries,0);
  });
  test("System mode chooses an actually installed theme name", () => {
    const c=choice("cpu",systemAppearance,["processor-symbolic"]);
    assert(c.type==="theme");eq(c.name,"processor-symbolic");
  });
  test("System icon name override has priority over automatic candidates", () => {
    const c=choice("memory",{...systemAppearance,systemNames:{memory:"my-ram-symbolic"}},["my-ram-symbolic","memory-symbolic"]);
    assert(c.type==="theme");eq(c.name,"my-ram-symbolic");
  });
  test("A missing custom name falls back to the installed automatic candidate", () => {
    const c=choice("memory",{...systemAppearance,systemNames:{memory:"absent"}},["memory-symbolic"]);
    assert(c.type==="theme");eq(c.name,"memory-symbolic");
  });
  test("A missing theme icon falls back to a bundled icon when enabled", () => {eq(choice("temperature",systemAppearance).type,"file");});
  test("System-only users get text, never an unwanted applet icon", () => {eq(choice("temperature",{...systemAppearance,iconFallback:false}).type,"text");});
  test("Missing bundled assets degrade to readable text", () => {eq(choice("cpu",appearance,[],false).type,"text");});
  test("Icon name validation refuses paths, URIs, commands and overlong input", () => {
    for (const value of ["/tmp/icon.svg","../cpu", "https://x", "cpu; reboot", "cpu $(id)","a".repeat(129),"", ".."])
      eq(CinnaMetrics.validIconName(value),null);
    eq(CinnaMetrics.validIconName("  org.example.Cpu-symbolic  "),"org.example.Cpu-symbolic");
  });
  test("Icon name validation cannot send unsafe paths to the theme resolver", () => {
    const looked:string[]=[];
    CinnaMetrics.chooseIcon("cpu",{...systemAppearance,systemNames:{cpu:"/tmp/nope"}},"/app",name=>{looked.push(name);return false;},()=>true);
    assert(!looked.includes("/tmp/nope"));
  });
  test("Receive and transmit resolve to distinct system icons", () => {
    const rx=choice("download",systemAppearance,["go-down-symbolic","go-up-symbolic"]);
    const tx=choice("upload",systemAppearance,["go-down-symbolic","go-up-symbolic"]);
    assert(rx.type==="theme"&&tx.type==="theme");eq(rx.name,"go-down-symbolic");eq(tx.name,"go-up-symbolic");
  });
  test("Hardware groups receive semantic CPU, memory, storage and Wi-Fi icons", () => {
    eq(CinnaMetrics.hardwareIcon("coretemp"),"cpu");eq(CinnaMetrics.hardwareIcon("k10temp"),"cpu");
    eq(CinnaMetrics.hardwareIcon("spd5118"),"memory");eq(CinnaMetrics.hardwareIcon("nvme"),"storage");
    eq(CinnaMetrics.hardwareIcon("iwlwifi_1_8"),"wifi");eq(CinnaMetrics.hardwareIcon("acpitz_0"),"temperature");
  });
  test("Icon sizing follows the panel and clamps malformed manual sizes", () => {
    eq(CinnaMetrics.effectiveIconSize(0,22),22);eq(CinnaMetrics.effectiveIconSize(0,NaN),16);
    eq(CinnaMetrics.effectiveIconSize(5,22),12);eq(CinnaMetrics.effectiveIconSize(99,16),32);
    eq(CinnaMetrics.effectiveIconSize(NaN,18),18);
    eq(CinnaMetrics.effectiveIconSize(32,28,24),24,"never larger than the panel");eq(CinnaMetrics.effectiveIconSize(0,28,22),22);
    eq(CinnaMetrics.effectiveIconSize(16,28,40),16);eq(CinnaMetrics.effectiveIconSize(0,28,0),28);eq(CinnaMetrics.effectiveIconSize(0,28,NaN),28);
  });
  test("Icon and text modes share exactly the same ordered metric values", () => {
    const list=CinnaMetrics.panelReadings(snapshot(),opts);
    eq(list.map(x=>x.kind).join(),"cpu,memory,temperature,download,upload");
    eq(list.map(x=>`${x.prefix} ${x.value}`).join("  "),CinnaMetrics.formatPanel(snapshot(),opts));
  });
  test("Vertical compactor shortens units without changing alarms or quick values", () => {
    eq(CinnaMetrics.compactVerticalMetricValue("42 °C","temperature"),"42°");
    eq(CinnaMetrics.compactVerticalMetricValue("42 °C !","temperature"),"42° !");
    eq(CinnaMetrics.compactVerticalMetricValue("3.04 KiB/s","rate"),"3.0K");
    eq(CinnaMetrics.compactVerticalMetricValue("12.1 KiB/s","rate"),"12K");eq(CinnaMetrics.compactVerticalMetricValue("382 KiB/s","rate"),"382K");
    eq(CinnaMetrics.compactVerticalMetricValue("9.97 MiB/s","rate"),"10M");eq(CinnaMetrics.compactVerticalMetricValue("876 B/s","rate"),"876B");
    eq(CinnaMetrics.compactVerticalMetricValue("12.3 Mbit/s","rate"),"12Mb");eq(CinnaMetrics.compactVerticalMetricValue("-- B/s","rate"),"-- B/s");
    eq(CinnaMetrics.compactVerticalMetricValue("0 B/s","rate"),"0B","bytes are whole");eq(CinnaMetrics.compactVerticalMetricValue("7 B/s","rate"),"7B");eq(CinnaMetrics.compactVerticalMetricValue("0 bit/s","rate"),"0b");
    eq(CinnaMetrics.compactVerticalMetricValue("5.84 GiB","bytes"),"5.84G");
    eq(CinnaMetrics.compactVerticalMetricValue("3.47 GHz","frequency"),"3.47G");
    eq(CinnaMetrics.compactVerticalMetricValue("78%","percent"),"78%");
    eq(CinnaMetrics.compactVerticalMetricLabel("Processor total"),"Proce…");
  });
  test("Faulty manual temperature is not displayed even with a numeric payload", () => {
    const list=CinnaMetrics.panelReadings(snapshot(2,[reading(80,"fault")]),{...opts,temperatureSensor:"cpu"});
    eq(list.find(x=>x.kind==="temperature")?.value,"-- \u00b0C");
  });
  test("Temperature alarm is retained in the panel", () => {
    const item={...reading(85),alarm:true};
    assert(CinnaMetrics.panelReadings(snapshot(2,[item]),opts).find(x=>x.kind==="temperature")!.value.endsWith(" !"));
  });
  test("Icon service caches theme-name discovery", () => {
    MockNative.themeIcons=new Set(["cpu-symbolic"]);const service=iconService();
    const before=MockNative.themeLookups;service.resolve("cpu",systemAppearance);
    const looked=MockNative.themeLookups;assert(looked>before);
    for(let i=0;i<100;i++)service.resolve("cpu",systemAppearance);
    eq(MockNative.themeLookups,looked);service.dispose();
  });
  test("Icon service reuses GIcons and only applies changed size/source", () => {
    const service=iconService(),icon=service.create();
    service.apply(icon,"cpu",appearance,16,true);const g=MockNative.gicons,sets=MockNative.iconSets;
    for(let i=0;i<100;i++)service.apply(icon,"cpu",appearance,16,true);
    eq(MockNative.gicons,g);eq(MockNative.iconSets,sets);
    service.apply(icon,"cpu",appearance,20,true);eq(MockNative.gicons,g);eq(icon.icon_size,20);
    service.dispose();icon.destroy();
  });
  test("Theme change invalidates cached missing-name results", () => {
    MockNative.themeIcons=new Set();let signals=0;const service=iconService(()=>{signals++;});
    eq(service.resolve("cpu",systemAppearance).type,"file");
    MockNative.themeIcons.add("cpu-symbolic");MockNative.textureCache.emit("icon-theme-changed");
    eq(signals,1);eq(service.resolve("cpu",systemAppearance).type,"theme");service.dispose();
  });
  test("Icon service disconnects its theme listener exactly once", () => {
    const listeners=MockNative.textureCache.listeners.size;let calls=0;const service=iconService(()=>{calls++;});
    eq(MockNative.textureCache.listeners.size,listeners+1);service.dispose();service.dispose();
    eq(MockNative.textureCache.listeners.size,listeners);MockNative.textureCache.emit("icon-theme-changed");eq(calls,0);
  });
  test("Unavailable theme lookup API safely uses bundled or text fallbacks", () => {
    const getter=MockNative.textureCache.get_icon_theme;MockNative.textureCache.get_icon_theme=undefined;
    const service=iconService();eq(service.resolve("cpu",systemAppearance).type,"file");
    eq(service.resolve("cpu",{...systemAppearance,iconFallback:false}).type,"text");service.dispose();
    MockNative.textureCache.get_icon_theme=getter;
  });
  test("Icon catalog supports XApp xsi-*-symbolic theme icons while preferring standard names", () => {
    MockNative.themeIcons = new Set(["xsi-cpu-symbolic", "xsi-ram-symbolic", "xsi-temperature-symbolic", "xsi-fan-symbolic", "xsi-power-symbolic", "xsi-emblem-system-symbolic"]);
    const service = iconService();
    eq(JSON.stringify(service.resolve("cpu", systemAppearance)), JSON.stringify({ type: "theme", name: "xsi-cpu-symbolic" }));
    eq(JSON.stringify(service.resolve("temperature", systemAppearance)), JSON.stringify({ type: "theme", name: "xsi-temperature-symbolic" }));
    eq(JSON.stringify(service.resolve("fan", systemAppearance)), JSON.stringify({ type: "theme", name: "xsi-fan-symbolic" }));
    MockNative.themeIcons.add("cpu-symbolic");
    MockNative.textureCache.emit("icon-theme-changed");
    eq(JSON.stringify(service.resolve("cpu", systemAppearance)), JSON.stringify({ type: "theme", name: "cpu-symbolic" }));
    service.dispose();
  });
  function registryFor(s: CinnaMetrics.MetricsSnapshot, o = opts): CinnaMetrics.MetricRegistry {
    const registry = new CinnaMetrics.MetricRegistry(); registry.update(s, o, new CinnaMetrics.I18n()); return registry;
  }
  function alertOptions(overrides: Partial<CinnaMetrics.AlertOptions> = {}): CinnaMetrics.AlertOptions {
    return { ...CinnaMetrics.defaultAlertOptions(), ...overrides };
  }
  function cpuSnapshot(percent: number, timestamp: number, sensors: readonly CinnaMetrics.SensorReading[] = [reading(45)]): CinnaMetrics.MetricsSnapshot {
    const base=snapshot(percent,sensors);return {...base,timestamp,cpu:{...base.cpu!,percent,cores:[{id:"cpu0",label:"CPU 0",percent}]}};
  }
  const legacyBase = CinnaMetrics.migrateLegacyPanel(opts);
  function legacyLayout(): readonly CinnaMetrics.PanelMetricConfig[] { return CinnaMetrics.normalizePanelLayout(legacyBase); }
  function dynamicPanel(s = snapshot(), layout = legacyLayout(), a = appearance): {service:CinnaMetrics.IconService,panel:CinnaMetrics.PanelView,registry:CinnaMetrics.MetricRegistry} {
    const service=iconService(),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    panel.update(s,opts,a,layout); return {service,panel,registry};
  }
  test("CPU average temperature uses core-like readings and ignores package", () => {
    const sensors=[reading(60,"ok",sensor("package","coretemp","Package id 0")),reading(40,"ok",sensor("c0","coretemp","Core 0")),reading(50,"ok",sensor("c1","coretemp","Core 1"))];
    near(CinnaMetrics.cpuAverageTemperature(sensors),45);
  });
  test("CPU average temperature falls back to package when cores are not exposed", () => {
    eq(CinnaMetrics.cpuAverageTemperature([reading(60,"ok",sensor("package","coretemp","Package id 0"))]),60);
  });
  test("Metric registry exposes logical CPU, RAM sizes, storage, derived temperature and raw sensors", () => {
    const sensors=[reading(40,"ok",sensor("c0","coretemp","Core 0")),reading(50,"ok",sensor("c1","coretemp","Core 1"))];
    const s=snapshot(12,sensors),r=registryFor(s);
    for(const id of ["cpu.total.usage","cpu.core.cpu0.usage","temperature.cpu.average","memory.total.bytes","memory.used.bytes",
      "storage.root.used.percent","storage.root.free.bytes","storage.root.total.bytes","storage.root.read.rate","storage.root.write.rate",
      "storage.root.read.iops","storage.root.write.iops","storage.root.utilization","network.selected.download",CinnaMetrics.metricIdForSensor("c0")]) assert(r.has(id),id);
  });
  test("Storage metrics format capacity, I/O rate, IOPS and utilization independently", () => {
    const s=snapshot(50),r=registryFor(s);
    near(r.get("storage.root.used.percent")!.resolve(s,opts).value as number | null,50);
    eq(r.get("storage.root.total.bytes")!.valueKind,"bytes");
    eq(r.get("storage.root.read.rate")!.valueKind,"rate");
    eq(r.get("storage.root.read.iops")!.valueKind,"iops");
    eq(r.get("storage.root.utilization")!.valueKind,"percent");
    const layout=[
      {...CinnaMetrics.defaultPanelMetric("storage.root.free.bytes"),format:3 as CinnaMetrics.PanelMetricFormat,precision:0},
      {...CinnaMetrics.defaultPanelMetric("storage.root.read.rate"),precision:1},
      {...CinnaMetrics.defaultPanelMetric("storage.root.read.iops"),precision:0}
    ];
    const {service,panel}=dynamicPanel(s,layout);const cells=(panel as any).cells as any[];
    assert(cells[0].label.get_text().includes("256 GiB"));
    assert(cells[1].label.get_text().includes("KiB/s"));
    assert(cells[2].label.get_text().includes("IOPS"));
    panel.destroy();service.dispose();
  });
  test("Default precision keeps temperature and percentages rounded but clocks and bytes detailed", () => {
    eq(CinnaMetrics.defaultMetricPrecision("temperature.cpu.average"),0);
    eq(CinnaMetrics.defaultMetricPrecision("temperature.selected"),0);
    eq(CinnaMetrics.defaultMetricPrecision("memory.used.percent"),0);
    eq(CinnaMetrics.defaultMetricPrecision("storage.root.used.percent"),0);
    eq(CinnaMetrics.defaultMetricPrecision("gpu.card0.usage"),0);
    eq(CinnaMetrics.defaultMetricPrecision("cpu.frequency.average"),2);
    eq(CinnaMetrics.defaultMetricPrecision("gpu.card0.clock.core"),2);
    eq(CinnaMetrics.defaultMetricPrecision("memory.used.bytes"),2);
  });
  test("Fresh stock layout inherits global precision", () => {
    const layout=CinnaMetrics.migrateLegacyPanel({showCpu:true,showMemory:true,showTemperature:true,showNetwork:true,memoryFormat:"percent"});
    eq(layout.map(row=>row.metric).join(),"cpu.total.usage,memory.used.percent,temperature.cpu.average,network.selected.download,network.selected.upload");
    for(const row of layout) eq(row.precision,-1);
  });
  test("Global precision profiles affect only temperatures and percentages", () => {
    const i18n=new CinnaMetrics.I18n();
    const temp:CinnaMetrics.MetricDefinition={id:"temperature.test",label:"Temp",shortLabel:"TEMP",group:"T",icon:"temperature",valueKind:"temperature",resolve:()=>({value:42.14,status:"ok"})};
    const pct:CinnaMetrics.MetricDefinition={id:"cpu.test.usage",label:"CPU",shortLabel:"CPU",group:"C",icon:"cpu",valueKind:"percent",resolve:()=>({value:7.36,status:"ok"})};
    const freq:CinnaMetrics.MetricDefinition={id:"cpu.frequency.average",label:"Freq",shortLabel:"MHz",group:"C",icon:"cpu",valueKind:"frequency",resolve:()=>({value:986.35,status:"ok"})};
    const inherited={...CinnaMetrics.defaultPanelMetric("temperature.test"),precision:-1};
    const frow={...CinnaMetrics.defaultPanelMetric("cpu.frequency.average"),precision:-1};
    const popts={...opts,precisionProfile:"clean" as const};
    eq(CinnaMetrics.formatMetricSample(temp,temp.resolve(snapshot(),popts),inherited,popts,i18n),"42 °C");
    eq(CinnaMetrics.formatMetricSample(pct,pct.resolve(snapshot(),popts),{...inherited,metric:"cpu.test.usage"},popts,i18n),"7%");
    eq(CinnaMetrics.formatMetricSample(freq,freq.resolve(snapshot(),popts),frow,popts,i18n),"986 MHz");
    eq(CinnaMetrics.formatMetricSample({...freq,resolve:()=>({value:2400,status:"ok"})},{value:2400,status:"ok"},frow,popts,i18n),"2.40 GHz");
    eq(CinnaMetrics.formatMetricSample(freq,freq.resolve(snapshot(),popts),{...frow,precision:2},popts,i18n),"986.35 MHz");
    eq(CinnaMetrics.formatMetricSample(temp,temp.resolve(snapshot(),popts),inherited,{...popts,precisionProfile:"standard"},i18n),"42.1 °C");
    eq(CinnaMetrics.formatMetricSample(temp,temp.resolve(snapshot(),popts),inherited,{...popts,precisionProfile:"high"},i18n),"42.14 °C");
  });
  test("Per-metric decimal override always beats global precision", () => {
    const i18n=new CinnaMetrics.I18n(),def:CinnaMetrics.MetricDefinition={id:"temperature.test",label:"Temp",shortLabel:"TEMP",group:"T",icon:"temperature",valueKind:"temperature",resolve:()=>({value:42.146,status:"ok"})};
    const base=CinnaMetrics.defaultPanelMetric("temperature.test");
    eq(CinnaMetrics.formatMetricSample(def,def.resolve(snapshot(),opts),{...base,precision:3},{...opts,precisionProfile:"clean"},i18n),"42.146 °C");
    eq(CinnaMetrics.formatMetricSample(def,def.resolve(snapshot(),opts),{...base,precision:0},{...opts,precisionProfile:"high"},i18n),"42 °C");
  });
  test("Per-metric precision applies to technical values and adaptive formats", () => {
    const i18n=new CinnaMetrics.I18n();
    const render=(kind:CinnaMetrics.MetricValueKind,value:number,precision:number,format=0):string => {
      const def:CinnaMetrics.MetricDefinition={id:`audit.${kind}`,label:kind,shortLabel:kind,group:"Audit",icon:"hardware",valueKind:kind,
        resolve:()=>({value,status:"ok"})};
      const config={...CinnaMetrics.defaultPanelMetric(def.id),precision,format:format as CinnaMetrics.PanelMetricFormat};
      return CinnaMetrics.formatMetricSample(def,def.resolve(snapshot(),opts),config,opts,i18n);
    };
    eq(render("frequency",2345.6,0),"2 GHz");
    eq(render("frequency",2345.6,3),"2.346 GHz");
    eq(render("power",123.45,2),"123.45 W");
    eq(render("power",12.5,0),"13 W");
    eq(render("voltage",12.5,0),"13 V");
    eq(render("current",2.5,0),"3 A");
    eq(render("latency",3.5,0),"4 ms");
    eq(render("bytes",1536,2),"1.50 KiB");
    eq(render("rate",1536,0),"2 KiB/s");
    eq(render("bytes",1536,3,2),"1.500 KiB");
    eq(render("rate",1536,3,6),"1.500 KiB/s");
    eq(render("rate",1536,-1),"1.50 KiB/s");
  });
  test("Temperature sensor faults remain distinguishable from missing readings", () => {
    const i18n=new CinnaMetrics.I18n();
    const def:CinnaMetrics.MetricDefinition={id:"temperature.selected",label:"Temperature",shortLabel:"TEMP",group:"T",icon:"temperature",valueKind:"temperature",
      resolve:()=>({value:null,status:"fault"})};
    const config=CinnaMetrics.defaultPanelMetric(def.id);
    eq(CinnaMetrics.formatMetricSample(def,{value:null,status:"fault"},config,opts,i18n),i18n.status("fault"));
    eq(CinnaMetrics.formatMetricSample(def,{value:null,status:"disabled"},config,opts,i18n),i18n.status("disabled"));
    eq(CinnaMetrics.formatMetricSample(def,{value:null,status:"invalid"},config,opts,i18n),i18n.status("invalid"));
    eq(CinnaMetrics.formatMetricSample(def,{value:null,status:"unavailable"},config,opts,i18n),"-- °C");
  });
  test("v4 precision migration converts only former defaults to inheritance", () => {
    const old=[{...CinnaMetrics.defaultPanelMetric("temperature.cpu.average"),precision:0},{...CinnaMetrics.defaultPanelMetric("cpu.frequency.average"),precision:2},{...CinnaMetrics.defaultPanelMetric("memory.used.percent"),precision:2}];
    const migrated=CinnaMetrics.migrateDefaultPrecisionV4(old);eq(migrated[0].precision,-1);eq(migrated[1].precision,-1);eq(migrated[2].precision,2);
  });
  test("v3 temperature migration changes only the untouched v2 stock layout", () => {
    const old=["cpu.total.usage","memory.used.percent","temperature.selected","network.selected.download","network.selected.upload"]
      .map(metric=>({...CinnaMetrics.defaultPanelMetric(metric),precision:0}));
    const migrated=CinnaMetrics.migrateDefaultTemperatureV3(old);eq(migrated[2].metric,"temperature.cpu.average");eq(migrated[2].precision,0);
    const customized=old.map(row=>({...row}));customized[2]={...customized[2],label:"Package",labelMode:1,showLabel:true};
    eq(CinnaMetrics.migrateDefaultTemperatureV3(customized)[2].metric,"temperature.selected");
  });

  test("Adaptive alerts distinguish a sudden CPU jump from sustained high load", () => {
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();
    let s=cpuSnapshot(12,0),r=registryFor(s);let states=evaluator.evaluate(s,r,opts,a,true);
    eq(states.get("cpu.total.usage")!.severity,"normal");eq(states.get("cpu.total.usage")!.spike,false);
    s=cpuSnapshot(40,5);r.update(s,opts,new CinnaMetrics.I18n());states=evaluator.evaluate(s,r,opts,a,true);
    eq(states.get("cpu.total.usage")!.severity,"normal");eq(states.get("cpu.total.usage")!.spike,true);
    for(const [value,time] of [[20,10],[30,15],[45,20],[58,25],[70,30]] as const){
      s=cpuSnapshot(value,time);r.update(s,opts,new CinnaMetrics.I18n());states=evaluator.evaluate(s,r,opts,a,true);
      eq(states.get("cpu.total.usage")!.spike,false);
    }
    eq(states.get("cpu.total.usage")!.severity,"attention");
    s=cpuSnapshot(85,35);r.update(s,opts,new CinnaMetrics.I18n());states=evaluator.evaluate(s,r,opts,a,true);eq(states.get("cpu.total.usage")!.severity,"warning");
    s=cpuSnapshot(90,40);r.update(s,opts,new CinnaMetrics.I18n());states=evaluator.evaluate(s,r,opts,a,true);eq(states.get("cpu.total.usage")!.severity,"critical");eq(states.get("cpu.total.usage")!.spike,false);
  });
  test("Abrupt RAM rise into an attention level keeps both sustained severity and a spike event", () => {
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();
    const base=snapshot(0);
    let s:any={...base,timestamp:0,memory:{...base.memory!,percent:55}},r=registryFor(s);
    evaluator.evaluate(s,r,opts,a,true);
    s={...s,timestamp:5,memory:{...s.memory,percent:78}};r.update(s,opts,new CinnaMetrics.I18n());
    const st=evaluator.evaluate(s,r,opts,a,true).get("memory.used.percent")!;
    eq(st.severity,"attention");eq(st.spike,true);
  });
  test("An abrupt transition into critical can pulse once before settling critical", () => {
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();let s=cpuSnapshot(50,0),r=registryFor(s);
    evaluator.evaluate(s,r,opts,a,true);
    s=cpuSnapshot(95,5);r.update(s,opts,new CinnaMetrics.I18n());let st=evaluator.evaluate(s,r,opts,a,true).get("cpu.total.usage")!;
    eq(st.severity,"critical");eq(st.spike,true);
    s=cpuSnapshot(100,10);r.update(s,opts,new CinnaMetrics.I18n());st=evaluator.evaluate(s,r,opts,a,true).get("cpu.total.usage")!;
    eq(st.severity,"critical");eq(st.spike,false);
  });
  test("Alert hysteresis prevents CPU color flicker around a boundary", () => {
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();let r:CinnaMetrics.MetricRegistry;
    let s=cpuSnapshot(90,0);r=registryFor(s);let st=evaluator.evaluate(s,r,opts,a,true);eq(st.get("cpu.total.usage")!.severity,"critical");
    s=cpuSnapshot(88,5);r.update(s,opts,new CinnaMetrics.I18n());st=evaluator.evaluate(s,r,opts,a,true);eq(st.get("cpu.total.usage")!.severity,"critical");
    s=cpuSnapshot(86,10);r.update(s,opts,new CinnaMetrics.I18n());st=evaluator.evaluate(s,r,opts,a,true);eq(st.get("cpu.total.usage")!.severity,"warning");
  });
  test("RAM alert boundaries retain severity until usage falls below the hysteresis margin", () => {
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions(),base=snapshot(0);
    const r=registryFor(base);
    const cases=[
      [72,"normal"],[74.9,"normal"],[75,"attention"],
      [72.3,"attention"],[72,"attention"],[71.9,"normal"],
      [82,"attention"],[84.9,"attention"],[85,"warning"],
      [82.3,"warning"],[82,"warning"],[81.9,"attention"],
      [94.9,"warning"],[95,"critical"],[92,"critical"],[91.9,"warning"],[70,"normal"]
    ] as const;
    cases.forEach(([percent,severity],index)=>{
      const s={...base,timestamp:index*5,memory:{...base.memory!,percent}};
      r.update(s,opts,new CinnaMetrics.I18n());
      eq(evaluator.evaluate(s,r,opts,a,true).get("memory.used.percent")!.severity,severity);
    });
    eq(CinnaMetrics.formatPercentPrecision(72.3,0),CinnaMetrics.formatPercentPrecision(71.9,0));
    eq(CinnaMetrics.formatPercentPrecision(82.3,0),CinnaMetrics.formatPercentPrecision(81.9,0));
  });
  test("A long sampling gap never produces a sudden-change pulse", () => {
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();let s=cpuSnapshot(10,0),r=registryFor(s);evaluator.evaluate(s,r,opts,a,true);
    s=cpuSnapshot(50,30);r.update(s,opts,new CinnaMetrics.I18n());const st=evaluator.evaluate(s,r,opts,a,true);
    eq(st.get("cpu.total.usage")!.spike,false);
  });
  test("Recommended temperature alerts derive thresholds from kernel max and critical values", () => {
    const tempSensor={...sensor("pkg","coretemp","Package id 0"),max:80,critical:100};
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();
    let s=cpuSnapshot(5,0,[reading(45,"ok",tempSensor)]),r=registryFor(s);evaluator.evaluate(s,r,opts,a,true);
    s=cpuSnapshot(5,5,[reading(70,"ok",tempSensor)]);r.update(s,opts,new CinnaMetrics.I18n());let st=evaluator.evaluate(s,r,opts,a,true);
    eq(st.get("temperature.cpu.average")!.severity,"attention");
    s=cpuSnapshot(5,10,[reading(80,"ok",tempSensor)]);r.update(s,opts,new CinnaMetrics.I18n());st=evaluator.evaluate(s,r,opts,a,true);
    eq(st.get("temperature.cpu.average")!.severity,"warning");
    s=cpuSnapshot(5,15,[reading(90,"ok",tempSensor)]);r.update(s,opts,new CinnaMetrics.I18n());st=evaluator.evaluate(s,r,opts,a,true);
    eq(st.get("temperature.cpu.average")!.severity,"critical");
  });
  test("Temperature can pulse on a sharp rise while remaining below sustained thresholds", () => {
    const tempSensor={...sensor("pkg","coretemp","Package id 0"),max:80,critical:100};
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();let s=cpuSnapshot(5,0,[reading(42,"ok",tempSensor)]),r=registryFor(s);evaluator.evaluate(s,r,opts,a,true);
    s=cpuSnapshot(5,5,[reading(54,"ok",tempSensor)]);r.update(s,opts,new CinnaMetrics.I18n());const st=evaluator.evaluate(s,r,opts,a,true);
    eq(st.get("temperature.cpu.average")!.severity,"normal");eq(st.get("temperature.cpu.average")!.spike,true);
  });
  test("RAM, storage capacity and low battery use different direction-aware policies", () => {
    const evaluator=new CinnaMetrics.AlertEvaluator(),a=alertOptions();const base=snapshot(5);
    const memory={...base.memory!,percent:86};const root={...base.storage!.root!,usedPercent:91};
    const battery:any={id:"BAT0",name:"BAT0",manufacturer:null,model:null,status:"Discharging",capacityPercent:9,
      energyNowWh:null,energyFullWh:null,energyFullDesignWh:null,powerWatts:null,voltageVolts:null,currentAmps:null,cycleCount:null,healthPercent:null,
      timeToEmptySeconds:null,timeToFullSeconds:null,capabilities:["capacity","status"]};
    const s:any={...base,timestamp:5,memory,storage:{...base.storage!,root},battery:{batteries:[battery]}};const r=registryFor(s);
    const st=evaluator.evaluate(s,r,opts,a,true);
    eq(st.get("memory.used.percent")!.severity,"warning");eq(st.get("storage.root.used.percent")!.severity,"warning");
    eq(st.get(CinnaMetrics.metricIdForBattery("BAT0","capacity"))!.severity,"warning");
  });
  test("Low battery is not an alert while plugged in", () => {
    const base=snapshot(5);
    for (const status of ["Charging","Not charging","Full"]) {
      const battery:any={id:"BAT0",name:"BAT0",manufacturer:null,model:null,status,capacityPercent:4,energyNowWh:null,energyFullWh:null,energyFullDesignWh:null,
        powerWatts:null,voltageVolts:null,currentAmps:null,cycleCount:null,healthPercent:null,timeToEmptySeconds:null,timeToFullSeconds:null,capabilities:["capacity","status"]};
      const s:any={...base,timestamp:5,battery:{batteries:[battery]}};
      eq(new CinnaMetrics.AlertEvaluator().evaluate(s,registryFor(s),opts,alertOptions(),true).get(CinnaMetrics.metricIdForBattery("BAT0","capacity")),undefined);
    }
  });
  test("Read-only and image filesystems are never a full-disk alert", () => {
    const base:any=snapshot(5);
    const mount=(path:string,fsType:string,readOnly:boolean)=>({path,source:"/dev/sda1",fsType,deviceName:"sda1",readOnly,totalBytes:100,usedBytes:100,freeBytes:0,usedPercent:100});
    const s:any={...base,storage:{...(base.storage??{root:null,devices:[]}),mounts:[mount("/media/u/Linux Mint","iso9660",true),mount("/media/u/ro","ext4",true),mount("/media/u/data","ext4",false)]}};
    const st=new CinnaMetrics.AlertEvaluator().evaluate(s,registryFor(s),opts,alertOptions(),true);
    eq(st.get(CinnaMetrics.metricIdForStorageMount("/media/u/Linux Mint","usage")),undefined,"install ISO pendrive");
    eq(st.get(CinnaMetrics.metricIdForStorageMount("/media/u/ro","usage")),undefined,"read-only mount");
    eq(st.get(CinnaMetrics.metricIdForStorageMount("/media/u/data","usage"))!.severity,"critical","a writable full disk still alerts");
    const parsed=CinnaMetrics.parseMountInfo("40 36 8:1 / /media/u/iso ro,nosuid - iso9660 /dev/sda1 ro\n41 36 8:3 / /media/u/w rw - ext4 /dev/sda3 rw\n");
    eq(parsed.map(m=>m.readOnly).join(),"true,false");
  });
  test("High GPU utilization is intentionally not treated as a health alert", () => {
    const base:any=snapshot(5);base.gpu={devices:[{id:"intel:0000:00:02.0",card:"card0",vendor:"Intel",driver:"i915",name:"Intel",pciAddress:"0000:00:02.0",
      usagePercent:99,memoryUsedBytes:null,memoryTotalBytes:null,memoryUsagePercent:null,memoryKind:null,sharedMemoryUsedBytes:null,sharedMemoryTotalBytes:null,
      coreClockMHz:1000,requestedCoreClockMHz:null,memoryClockMHz:null,temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage"]}]};
    const r=registryFor(base),st=new CinnaMetrics.AlertEvaluator().evaluate(base,r,opts,alertOptions(),true);
    eq(st.get(CinnaMetrics.metricIdForGpu("intel:0000:00:02.0","usage")),undefined);
  });
  test("Kernel hardware alarm bits override disabled level coloring", () => {
    const alarming={...reading(50,"ok",{...sensor("alarm-temp","coretemp","Package id 0"),max:80,critical:100}),alarm:true};
    const s=cpuSnapshot(5,5,[alarming]),r=registryFor(s),st=new CinnaMetrics.AlertEvaluator().evaluate(s,r,opts,alertOptions({levelsEnabled:false}),true);
    eq(st.get(CinnaMetrics.metricIdForSensor("alarm-temp"))!.severity,"critical");
  });
  test("Custom alert thresholds are ignored until customization is enabled", () => {
    const s=cpuSnapshot(55,5),r=registryFor(s),e=new CinnaMetrics.AlertEvaluator();
    let st=e.evaluate(s,r,opts,alertOptions({cpuAttention:50,cpuWarning:60,cpuCritical:70,customThresholds:false}),true);
    eq(st.get("cpu.total.usage")!.severity,"normal");
    st=e.evaluate(s,r,opts,alertOptions({cpuAttention:50,cpuWarning:60,cpuCritical:70,customThresholds:true}),false);
    eq(st.get("cpu.total.usage")!.severity,"attention");
  });

  test("Default dynamic panel preserves CPU, RAM, temperature, receive and transmit order", () => {
    const {service,panel}=dynamicPanel(); const cells=(panel as any).cells as any[]; eq(cells.length,5);
    eq(cells.map(cell=>cell.config.metric).join(),"cpu.total.usage,memory.used.percent,temperature.cpu.average,network.selected.download,network.selected.upload");
    for(const cell of cells){assert(cell.icon.visible);assert(cell.box.visible);}
    eq(cells[0].label.get_text(),CinnaMetrics.formatPercent(snapshot().cpu?.percent));
    assert(cells[2].icon.gicon.file.path.endsWith("temperature-symbolic.svg")); panel.destroy();service.dispose();
  });
  test("Panel sustained alerts color icon and value; a spike pulses icon and value together", () => {
    const service=iconService(),s=cpuSnapshot(40,5),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    const alerts=new Map<string,CinnaMetrics.MetricAlertState>([["cpu.total.usage",{severity:"normal",spike:true}]]);
    panel.update(s,opts,appearance,layout,16,alerts,alertOptions({pulseStyle:"subtle"}));
    const cell=(panel as any).cells[0],source=cell.pulseSource;assert(cell.label.styleClasses.has("cinnametrics-alert-spike"));
    assert(cell.icon.styleClasses.has("cinnametrics-alert-spike"),"icon pulses with the value");assert(!cell.box.styleClasses?.has("cinnametrics-alert-spike"));assert(source!==null);
    const timer=MockNative.timers.get(source);eq(timer.ms,700);timer.fn();MockNative.timers.delete(source);
    assert(!cell.label.styleClasses.has("cinnametrics-alert-spike"));assert(!cell.icon.styleClasses.has("cinnametrics-alert-spike"));eq(cell.pulseSource,null);
    const attention=new Map<string,CinnaMetrics.MetricAlertState>([["cpu.total.usage",{severity:"attention",spike:false}]]);
    panel.update({...s,timestamp:10},opts,appearance,layout,16,attention,alertOptions());
    assert(cell.label.styleClasses.has("cinnametrics-alert-attention"));assert(cell.icon.styleClasses.has("cinnametrics-alert-attention"));
    assert(!cell.label.styleClasses.has("cinnametrics-alert-spike"));assert(!cell.box.styleClasses?.has("cinnametrics-alert-attention"));
    panel.update({...s,timestamp:11},opts,appearance,layout,16,alerts,alertOptions({pulseStyle:"normal"}));
    eq(MockNative.timers.get(cell.pulseSource).ms,1000);
    panel.destroy();service.dispose();
  });
  test("Reserved panel width still shrinks once a whole window of narrower values passed", () => {
    const fixed={...appearance,fixedWidths:true};
    const service=iconService(),registry=registryFor(cpuSnapshot(100,1)),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    panel.update(cpuSnapshot(100,1),opts,fixed,layout);const cell=(panel as any).cells[0],footprint=()=>cell.label.get_preferred_width(-1)[1];
    const wide=footprint();
    for(let t=2;t<20;t++)panel.update(cpuSnapshot(t%2?5:6,t),opts,fixed,layout);
    assert(footprint()<wide,"reserved slack is not measured back as the text width");
    eq(cell.label.margin_right,0,"no slack once the narrow values are the widest of the window");panel.destroy();service.dispose();
  });
  test("WidthReserve keeps the widest recent value and shrinks after a full window", () => {
    const w=new CinnaMetrics.WidthReserve(3);eq(w.push(40),40);eq(w.push(70),70);eq(w.push(50),70);eq(w.push(50),70);eq(w.push(45),50);
    eq(w.push(Number.NaN),50);eq(w.push(0),50);w.reset();eq(w.current(),0);
  });
  test("By default panel values keep no width slack, so gaps between metrics stay equal", () => {
    const service=iconService(),registry=registryFor(cpuSnapshot(100,1)),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    panel.update(cpuSnapshot(100,1),opts,appearance,layout);const cell=(panel as any).cells[0];
    panel.update(cpuSnapshot(5,2),opts,appearance,layout);eq(cell.label.margin_right ?? 0,0,"no slack after a narrower value");
    panel.update(cpuSnapshot(100,3),opts,{...appearance,fixedWidths:true},layout);panel.update(cpuSnapshot(5,4),opts,{...appearance,fixedWidths:true},layout);
    assert(cell.label.margin_right>0,"fixed widths reserve slack");
    panel.update(cpuSnapshot(5,5),opts,appearance,layout);eq(cell.label.margin_right,0,"turning the option off drops the slack at once");
    panel.destroy();service.dispose();
  });
  test("Horizontal panel values reserve width so the applet does not jitter between samples", () => {
    const fixed={...appearance,fixedWidths:true};
    const service=iconService(),registry=registryFor(cpuSnapshot(100,1)),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    panel.update(cpuSnapshot(100,1),opts,fixed,layout);const cell=(panel as any).cells[0],footprint=()=>cell.label.get_preferred_width(-1)[1];
    const wide=footprint();assert(wide>0,"width measured");eq(cell.label.clutter_text.x_align,imports.gi.Clutter.ActorAlign.START,"values hug the icon");
    panel.update(cpuSnapshot(5,2),opts,fixed,layout);eq(footprint(),wide,"narrower value keeps the reserved footprint");
    assert(cell.label.margin_right>0,"slack sits outside the label as a right margin");
    eq(cell.label.min_width_set,false,"label size is never forced (spike pill hugs the text)");eq(cell.label.natural_width_set,false);
    panel.update(cpuSnapshot(5,3),opts,fixed,[{...layout[0],labelMode:1}]);assert(footprint()>wide,"label change re-measures");
    panel.setOrientation(imports.gi.St.Side.LEFT);eq(cell.label.margin_right,0,"vertical panels do not reserve width");
    panel.update(cpuSnapshot(100,4),opts,fixed,[{...layout[0],labelMode:1}]);eq(cell.label.margin_right,0);
    panel.destroy();service.dispose();
  });
  test("Critical alerts rely on color and bold, with spoken severity, and no '!' in panel and popup", () => {
    const i18n=new CinnaMetrics.I18n();
    eq(CinnaMetrics.withoutAlarmMarker("95 °C !"),"95 °C");eq(CinnaMetrics.withoutAlarmMarker("80%"),"80%");eq(CinnaMetrics.withoutAlarmMarker("Wi-Fi!"),"Wi-Fi!");
    eq(CinnaMetrics.alertSeverityText({severity:"normal",spike:false},i18n),"");
    const service=iconService(),s=cpuSnapshot(96,1),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,i18n);
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    const critical=new Map<string,CinnaMetrics.MetricAlertState>([["cpu.total.usage",{severity:"critical",spike:false}]]);
    panel.update(s,opts,appearance,layout,16,critical,alertOptions());const cell=(panel as any).cells[0];
    assert(!/!/.test(cell.label.get_text()),"panel value has no !");assert(cell.label.styleClasses.has("cinnametrics-alert-critical"));
    assert(cell.box.accessible_name.includes(i18n.text("alertCritical")),"screen readers still hear the severity");
    panel.destroy();service.dispose();
    const m=menu();m.receive(s,opts,critical,true);m.toggle();const row=(m as any).rows.get("cpu");
    assert(!/!/.test(row.value.get_text()),"popup value has no !");assert(row.item.actor.accessible_name.includes(i18n.text("alertCritical")));
    m.destroy();
  });
  test("A hardware alarm keeps its '!' only where there is no color: the tooltip text", () => {
    const item={...reading(99,"ok",{...sensor("hot","coretemp","Package id 0"),max:80,critical:100}),alarm:true};
    assert(CinnaMetrics.panelReadings(snapshot(2,[item]),opts).find(x=>x.kind==="temperature")!.value.endsWith(" !"),"tooltip summary keeps the marker");
  });
  test("Light theme detection uses the theme's inherited text color", () => {
    const actor=(red:number,green:number,blue:number)=>{const classes=new Set<string>();return {classes,get_stage:()=>({}),
      get_theme_node:()=>({get_foreground_color:()=>({red,green,blue})}),add_style_class_name:(n:string)=>classes.add(n),remove_style_class_name:(n:string)=>classes.delete(n)};};
    eq(CinnaMetrics.themeTextIsDark(actor(255,255,255)),false);eq(CinnaMetrics.themeTextIsDark(actor(33,33,33)),true);
    eq(CinnaMetrics.themeTextIsDark({get_stage:()=>null}),null,"unmapped actors are not guessed");
    const light=actor(20,20,20);CinnaMetrics.syncLightBackgroundClass(light);assert(light.classes.has("cinnametrics-on-light"));
    const dark=actor(240,240,240);dark.classes.add("cinnametrics-on-light");CinnaMetrics.syncLightBackgroundClass(dark);assert(!dark.classes.has("cinnametrics-on-light"));
  });
  test("Panel auto-labels readings that share icon and value kind, but not RAM % next to RAM GiB", () => {
    const dev={id:"amd:0000:03:00.0",card:"card0",vendor:"AMD",driver:"amdgpu",name:"AMD card0",pciAddress:"0000:03:00.0",usagePercent:40,memoryUsedBytes:null,memoryTotalBytes:null,
      memoryUsagePercent:12,coreClockMHz:null,memoryClockMHz:null,temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage","memory.usage"] as CinnaMetrics.GpuCapability[]};
    const s:CinnaMetrics.MetricsSnapshot={...snapshot(),gpu:{devices:[dev]}};const service=iconService(),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    const gpuUsage=CinnaMetrics.metricIdForGpu(dev.id,"usage"),gpuMem=CinnaMetrics.metricIdForGpu(dev.id,"memory.usage");
    const layout=[CinnaMetrics.defaultPanelMetric("memory.used.percent"),CinnaMetrics.defaultPanelMetric("memory.used.bytes"),
      CinnaMetrics.defaultPanelMetric(gpuUsage),CinnaMetrics.defaultPanelMetric(gpuMem)].map((row,i)=>({...row,uid:`u${i}`}));
    panel.update(s,opts,appearance,layout);const cells=(panel as any).cells;
    eq(cells[0].label.get_text(),"75%","RAM % keeps icon only");assert(!cells[1].label.get_text().startsWith("RAM"),"RAM GiB keeps icon only");
    assert(cells[2].label.get_text().startsWith("GPU "),"GPU activity labeled");assert(cells[3].label.get_text().startsWith("VRAM"),"GPU memory activity labeled");
    panel.update(s,opts,appearance,[layout[0],layout[1],{...layout[2],labelMode:2},layout[3]]);
    assert(!cells[2].label.get_text().startsWith("GPU"),"explicit hide wins");assert(cells[3].label.get_text().startsWith("VRAM"));
    panel.destroy();service.dispose();
  });
  test("Spike red has temporary priority over sustained value color, then the level color is restored", () => {
    const service=iconService(),s=cpuSnapshot(78,5),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    const states=new Map<string,CinnaMetrics.MetricAlertState>([["cpu.total.usage",{severity:"attention",spike:true}]]);
    panel.update(s,opts,appearance,layout,16,states,alertOptions({pulseStyle:"subtle"}));
    const cell=(panel as any).cells[0],source=cell.pulseSource;
    for (const actor of [cell.icon,cell.label]) {
      assert(actor.styleClasses.has("cinnametrics-alert-spike"));
      assert(!actor.styleClasses.has("cinnametrics-alert-attention"),"sustained color must not mask spike red");
    }
    const timer=MockNative.timers.get(source);timer.fn();MockNative.timers.delete(source);
    for (const actor of [cell.icon,cell.label]) {
      assert(!actor.styleClasses.has("cinnametrics-alert-spike"));assert(actor.styleClasses.has("cinnametrics-alert-attention"));
    }
    panel.destroy();service.dispose();
  });
  test("Re-rendering the same snapshot never restarts a pulse; the new sustained level shows once it ends", () => {
    const service=iconService(),s=cpuSnapshot(40,5),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")],states=new Map<string,CinnaMetrics.MetricAlertState>([["cpu.total.usage",{severity:"normal",spike:true}]]);
    panel.update(s,opts,appearance,layout,16,states,alertOptions());const cell=(panel as any).cells[0],source=cell.pulseSource;
    const changed=new Map<string,CinnaMetrics.MetricAlertState>([["cpu.total.usage",{severity:"attention",spike:true}]]);
    panel.update(s,{...opts,precisionProfile:"high"},appearance,layout,16,changed,alertOptions());eq(cell.pulseSource,source);
    assert(cell.icon.styleClasses.has("cinnametrics-alert-spike"),"icon keeps pulsing");assert(cell.label.styleClasses.has("cinnametrics-alert-spike"));
    const t=MockNative.timers.get(source);t.fn();MockNative.timers.delete(source);
    for (const actor of [cell.icon,cell.label]) assert(actor.styleClasses.has("cinnametrics-alert-attention"));
    panel.destroy();service.dispose();assert(!MockNative.timers.has(source));
  });
  test("Vertical values wider than a narrow panel shrink their font instead of overflowing", () => {
    const service=iconService(),s=snapshot(),registry=registryFor(s);
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage"),CinnaMetrics.defaultPanelMetric("network.selected.download")];
    const wide:CinnaMetrics.MetricsSnapshot={...s,network:{...s.network!,rxBytesPerSecond:382*1024}};
    registry.update(wide,opts,new CinnaMetrics.I18n());
    const panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n(),imports.gi.St.Side.LEFT);
    panel.setPanelThickness(26);panel.update(wide,opts,appearance,layout,16);
    const cells=(panel as any).cells as any[];
    eq(cells[1].label.get_text(),"382K");assert(/^font-size: 0\.[0-9]+em;$/.test(cells[1].label.style),"wide value shrinks (28px > 22px available)");
    assert(!cells[0].label.style,"a value that fits keeps the theme size");
    panel.setPanelThickness(47);panel.update({...wide,timestamp:wide.timestamp+1},opts,appearance,layout,16);
    eq(cells[1].label.style,null,"a wider panel restores the theme size (never an empty style string)");
    const size=()=>cells[0].icon.icon_size;panel.setPanelThickness(24);panel.update(wide,opts,appearance,layout,28);eq(size(),22,"a thin vertical panel leaves room for the theme's icon margin");
    panel.setPanelThickness(40);panel.update(wide,opts,appearance,layout,28);eq(size(),28);
    panel.update(wide,opts,{...appearance,iconSize:32},layout,28);eq(size(),32);panel.setPanelThickness(24);panel.update(wide,opts,{...appearance,iconSize:32},layout,28);eq(size(),22,"chosen for a larger panel");
    panel.setPanelThickness(26);panel.update({...wide,timestamp:wide.timestamp+2},opts,appearance,layout,16);
    panel.setOrientation(imports.gi.St.Side.BOTTOM);eq(cells[1].label.style,null,"horizontal panels never keep the vertical fit");
    panel.destroy();service.dispose();
  });
  test("Vertical panel orientation stacks metrics and compacts wide units", () => {
    const service=iconService(),s=snapshot(),registry=registryFor(s);
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage"),CinnaMetrics.defaultPanelMetric("network.selected.download"),
      CinnaMetrics.defaultPanelMetric("memory.used.bytes"),CinnaMetrics.defaultPanelMetric("cpu.frequency.average")];
    const withFrequency:CinnaMetrics.MetricsSnapshot={...s,cpu:{...s.cpu!,frequencyAverageMHz:986.35},
      network:{...s.network!,rxBytesPerSecond:3.04*1024}};
    registry.update(withFrequency,opts,new CinnaMetrics.I18n());
    const panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n(),imports.gi.St.Side.LEFT);
    panel.update(withFrequency,opts,appearance,layout,18);
    const cells=(panel as any).cells as any[];assert((panel as any).actor.vertical);for(const cell of cells)assert(cell.box.vertical);
    eq(cells[0].label.get_text(),"50%");
    eq(cells[1].label.get_text(),"3.0K");
    assert(/^[0-9.]+[KMGTPE]$/.test(cells[2].label.get_text()));
    eq(cells[3].label.get_text(),"986M");
    assert(cells[1].box.accessible_name.includes("KiB/s"));
    panel.destroy();service.dispose();
  });
  test("Vertical panel labels stack above values without widening the panel", () => {
    const service=iconService(),s=snapshot(),registry=registryFor(s);
    const layout=[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),labelMode:1 as const,label:"Processor total"}];
    const panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n(),imports.gi.St.Side.RIGHT);
    panel.update(s,opts,appearance,layout);
    eq((panel as any).cells[0].label.get_text(),"Proce…\n50%");
    panel.destroy();service.dispose();
  });
  test("PanelView reflows in place between horizontal and vertical orientations", () => {
    const service=iconService(),s=snapshot(),registry=registryFor(s),layout=legacyLayout();
    const panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n(),imports.gi.St.Side.TOP);
    panel.update(s,opts,appearance,layout);const cells=(panel as any).cells as any[],first=cells[0].box,before=MockNative.destroyed;
    assert(!(panel as any).actor.vertical);panel.setOrientation(imports.gi.St.Side.LEFT);panel.update(s,opts,appearance,layout);
    assert((panel as any).actor.vertical&&cells[0].box.vertical);eq((panel as any).cells[0].box,first);eq(MockNative.destroyed,before);
    panel.setOrientation(imports.gi.St.Side.BOTTOM);panel.update(s,opts,appearance,layout);
    assert(!(panel as any).actor.vertical&&!cells[0].box.vertical);eq((panel as any).cells[0].label.get_text(),"50%");
    panel.destroy();service.dispose();
  });
  test("Compiled applet declares support for horizontal and vertical Cinnamon panels", async () => {
    MockNative.dirs.set("/sys/class/hwmon",[]);
    const applet:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},imports.gi.St.Side.LEFT,32,811);await flush();
    eq(applet.allowedLayout,imports.ui.applet.AllowedLayout.BOTH);assert(applet.panelView.actor.vertical);
    const panelActor=applet.panelView.actor;applet.on_orientation_changed(imports.gi.St.Side.TOP);assert(!panelActor.vertical);
    applet.on_orientation_changed(imports.gi.St.Side.RIGHT);assert(panelActor.vertical);
    applet.on_applet_removed_from_panel();await flush();
  });
  test("User can choose CPU0, average CPU temperature, RAM total and RAM used in exact order", () => {
    const sensors=[reading(40,"ok",sensor("c0","coretemp","Core 0")),reading(50,"ok",sensor("c1","coretemp","Core 1"))];
    const s=snapshot(7,sensors); const layout=[
      {...CinnaMetrics.defaultPanelMetric("cpu.core.cpu0.usage"),showLabel:true,labelMode:1 as const,label:"CPU0"},
      {...CinnaMetrics.defaultPanelMetric("temperature.cpu.average"),precision:0,showLabel:true,labelMode:1 as const,label:"AVG"},
      {...CinnaMetrics.defaultPanelMetric("memory.total.bytes"),showLabel:true,labelMode:1 as const,label:"Total",format:8 as CinnaMetrics.PanelMetricFormat,precision:2},
      {...CinnaMetrics.defaultPanelMetric("memory.used.bytes"),showLabel:true,labelMode:1 as const,label:"Usada",format:8 as CinnaMetrics.PanelMetricFormat,precision:2}
    ];
    const {service,panel}=dynamicPanel(s,layout); const cells=(panel as any).cells as any[];
    eq(cells.map(cell=>cell.config.metric).join(),layout.map(x=>x.metric).join());
    assert(cells[0].label.get_text().includes("CPU0 7%")); assert(cells[1].label.get_text().includes("AVG 45 °C"));
    assert(cells[2].label.get_text().startsWith("Total ")&&cells[2].label.get_text().endsWith(" GB"));
    assert(cells[3].label.get_text().startsWith("Usada ")&&cells[3].label.get_text().endsWith(" GB"));
    panel.destroy();service.dispose();
  });
  test("Text-only mode uses configured labels and performs no theme icon lookup", () => {
    const layout=[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),showLabel:true,labelMode:1 as const,label:"CPU geral"}];
    const {service,panel}=dynamicPanel(snapshot(),layout,{...systemAppearance,panelStyle:"text"}); const queries=MockNative.themeLookups;
    const cell=(panel as any).cells[0];assert(!cell.icon.visible);assert(cell.label.get_text().startsWith("CPU geral "));
    panel.update(snapshot(51),opts,{...systemAppearance,panelStyle:"text"},layout);eq(MockNative.themeLookups,queries);panel.destroy();service.dispose();
  });
  test("Per-metric icon mode can disable a glyph while keeping another", () => {
    const layout=[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),icon:3 as CinnaMetrics.PanelMetricIconMode},CinnaMetrics.defaultPanelMetric("memory.used.percent")];
    const {service,panel}=dynamicPanel(snapshot(),layout); const cells=(panel as any).cells as any[];
    assert(!cells[0].icon.visible);eq(cells[0].label.get_text(),"CPU 50%");assert(cells[1].icon.visible);panel.destroy();service.dispose();
  });
  test("100 dynamic metric updates allocate no icons, actors, GIcons or theme lookups", () => {
    const s=snapshot(),{service,panel,registry}=dynamicPanel(s);const layout=legacyLayout();
    const before=[MockNative.actors,MockNative.destroyed,MockNative.gicons,MockNative.themeLookups,MockNative.childMutations,MockNative.iconSets].join();
    for(let i=0;i<100;i++){const next=snapshot(i);registry.update(next,opts,new CinnaMetrics.I18n());panel.update(next,opts,appearance,layout);}
    eq([MockNative.actors,MockNative.destroyed,MockNative.gicons,MockNative.themeLookups,MockNative.childMutations,MockNative.iconSets].join(),before);panel.destroy();service.dispose();
  });
  test("Changing presentation modes reuses every dynamic panel cell", () => {
    const {service,panel}=dynamicPanel();const layout=legacyLayout();const actor=(panel as any).cells[0].box,before=MockNative.destroyed;
    for(const mode of ["text","icons-labels","icons"] as const)panel.update(snapshot(),opts,{...appearance,panelStyle:mode},layout);
    eq((panel as any).cells[0].box,actor);eq(MockNative.destroyed,before);panel.destroy();service.dispose();
  });
  test("Reordering layout rebuilds once and follows the exact user order", () => {
    const {service,panel}=dynamicPanel();const before=MockNative.destroyed;
    const layout=[CinnaMetrics.defaultPanelMetric("memory.used.percent"),CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    panel.update(snapshot(),opts,appearance,layout);const cells=(panel as any).cells as any[];eq(cells.map(c=>c.config.metric).join(),"memory.used.percent,cpu.total.usage");assert(MockNative.destroyed>before);
    const after=MockNative.destroyed;panel.update(snapshot(22),opts,appearance,layout);eq(MockNative.destroyed,after);panel.destroy();service.dispose();
  });
  test("Disabled dynamic rows are omitted and an empty layout keeps CinnaMetrics clickable", () => {
    const service=iconService(),s=snapshot(),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());
    panel.update(s,opts,appearance,[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),enabled:false}]);eq((panel as any).cells.length,0);assert((panel as any).placeholder.visible);
    panel.update(s,opts,appearance,[]);eq((panel as any).placeholder.get_text(),"CinnaMetrics");panel.destroy();service.dispose();
  });
  test("Icon size changes reuse dynamic actors without multiplying by screen scale", () => {
    const s=snapshot(),service=iconService(),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n()),layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    panel.update(s,opts,appearance,layout,24);const cell=(panel as any).cells[0];eq(cell.icon.icon_size,24);
    panel.update(s,opts,{...appearance,iconSize:18},layout,24);eq(cell.icon.icon_size,18);panel.destroy();service.dispose();
  });
  test("Menu icons are inserted before labels without replacing menu objects", () => {
    const service=iconService(),m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service);
    m.receive(snapshot(),opts);m.toggle();const row=(m as any).rows.get("cpu");
    assert((m as any).iconActors.has(row.item.actors[0].children[0]));eq(row.item.actors[0].children[1],row.name);
    m.destroy();service.dispose();
  });
  test("Popup colors metric name, icon and value for sustained severity, never pulses, and can disable all", () => {
    const service=iconService(),m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service);
    const states=new Map<string,CinnaMetrics.MetricAlertState>([["cpu.total.usage",{severity:"warning",spike:true}]]);
    m.receive(snapshot(85),opts,states,true);m.toggle();const row=(m as any).rows.get("cpu");
    assert(row.name.styleClasses.has("cinnametrics-alert-warning"));assert(row.value.styleClasses.has("cinnametrics-alert-warning"));assert(row.icon.styleClasses.has("cinnametrics-alert-warning"));
    assert(!row.value.styleClasses.has("cinnametrics-alert-spike"));assert(!row.icon.styleClasses.has("cinnametrics-alert-spike"));
    assert(!row.item.actor.styleClasses?.has("cinnametrics-alert-warning"));
    m.receive(snapshot(85),opts,states,false);assert(!row.value.styleClasses.has("cinnametrics-alert-warning"));
    assert(!row.name.styleClasses.has("cinnametrics-alert-warning"));assert(!row.icon.styleClasses.has("cinnametrics-alert-warning"));m.destroy();service.dispose();
  });

  test("Popup row toggles a metric without closing or rebuilding the menu", () => {
    const toggled:string[]=[];const service=iconService(),m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service,appearance,id=>toggled.push(id));
    m.receive(snapshot(),opts);m.toggle();const row=(m as any).rows.get("cpu");const before=[MockNative.actors,MockNative.destroyed,MockNative.removeAll].join();
    assert(row.pinLabel);eq(row.pinLabel.get_text(),"+");row.item.activate();eq(toggled.join(),"cpu.total.usage");
    assert(m.menu.isOpen);eq([MockNative.actors,MockNative.destroyed,MockNative.removeAll].join(),before);
    eq(row.pinLabel.opacity,0,"+ hidden until hover");row.item.active=true;row.item.emit("active-changed",true);eq(row.pinLabel.opacity,255,"+ shown on hover");
    row.item.active=false;row.item.emit("active-changed",false);eq(row.pinLabel.opacity,0);
    m.setPinnedMetrics(new Set(["cpu.total.usage"]));eq(row.pinLabel.get_text(),"\u2713");eq(row.pinLabel.opacity,255,"check always visible");m.destroy();service.dispose();
  });
  test("100 updates with icon-bearing submenus retain scroll and actor identity", () => {
    const service=iconService(),m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service);
    m.receive(snapshot(),opts);m.toggle();const child=(m as any).groups.get("hw:coretemp:device").item.menu;child.open();child.scroll=77;
    const before=[MockNative.actors,MockNative.destroyed,MockNative.removeAll,MockNative.childMutations,MockNative.iconSets].join();
    for(let i=0;i<100;i++)m.receive(snapshot(i),opts);
    assert(m.menu.isOpen&&child.isOpen);eq(child.scroll,77);
    eq([MockNative.actors,MockNative.destroyed,MockNative.removeAll,MockNative.childMutations,MockNative.iconSets].join(),before);
    m.destroy();service.dispose();
  });
  test("Toggling popup icons does not close or reconstruct open submenus", () => {
    const service=iconService(),m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service);
    m.receive(snapshot(),opts);m.toggle();(m as any).coreMenu.open();const before=MockNative.destroyed;
    m.setAppearance({...appearance,popupIcons:false});for(const icon of (m as any).iconActors.keys())assert(!icon.visible);
    m.setAppearance(appearance);assert(m.menu.isOpen&&(m as any).coreMenu.isOpen);eq(MockNative.destroyed,before);
    m.destroy();service.dispose();
  });
  test("Tooltip mirrors active panel metrics with their real values and no RAM formula text", () => {
    const base=snapshot(49);
    const s:CinnaMetrics.MetricsSnapshot={...base,cpu:{...base.cpu!,percent:7,frequencyAverageMHz:986.35},
      storage:{...storageFixture(3),root:{...storageFixture(3).root!,usedPercent:79}},
      network:{...base.network!,rxBytesPerSecond:3.04*1024,txBytesPerSecond:9.81*1024}};
    const i18n=new CinnaMetrics.I18n(),registry=registryFor(s);
    const layout=[
      CinnaMetrics.defaultPanelMetric("cpu.total.usage"),
      CinnaMetrics.defaultPanelMetric("temperature.selected"),
      CinnaMetrics.defaultPanelMetric("network.selected.download"),
      CinnaMetrics.defaultPanelMetric("network.selected.upload"),
      CinnaMetrics.defaultPanelMetric("storage.root.used.percent"),
      CinnaMetrics.defaultPanelMetric("memory.used.bytes"),
      CinnaMetrics.defaultPanelMetric("cpu.frequency.average")];
    const text=CinnaMetrics.formatTooltipSummary(s,opts,layout,registry,i18n,{version:"0.8.3",refreshInterval:5,maxMetricRows:8});
    assert(text.includes("CinnaMetrics v0.8.3"));
    assert(text.includes("CPU: 7%"));
    assert(text.includes("Temperatura: 49 °C"));
    assert(text.includes("Download: 3.04 KiB/s"));
    assert(text.includes("Upload: 9.81 KiB/s"));
    assert(text.includes("Armazenamento /: 79%"));
    assert(text.includes("RAM usada:"));
    assert(text.includes("Frequência CPU: 986 MHz"));
    assert(text.includes("Interface: eth0 · Atualização: 5 s"));
    assert(!text.includes("MemTotal")&&!text.includes("MemAvailable"));
  });
  test("Tooltip skips unavailable panel metrics and caps very large layouts", () => {
    const s=snapshot(50,[reading(40,"ok",sensor("nvme","nvme","Composite"))]),i18n=new CinnaMetrics.I18n(),registry=registryFor(s);
    const unavailable=CinnaMetrics.defaultPanelMetric("temperature.cpu.average");
    const repeated=Array.from({length:10},(_,i)=>({...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),uid:`tip-${i}`,label:`CPU ${i}`}));
    const text=CinnaMetrics.formatTooltipSummary(s,opts,[unavailable,...repeated],registry,i18n,{version:"x",refreshInterval:5,maxMetricRows:4});
    assert(!text.includes("Temperatura média CPU"));
    assert(text.includes("CPU 0: 50%")&&text.includes("CPU 3: 50%"));
    assert(!text.includes("CPU 4: 50%"));
    assert(text.includes("… +6 métricas no painel"));
  });
  test("Tooltip keeps distinct labels when two active metrics share a short label", () => {
    const s=snapshot(),i18n=new CinnaMetrics.I18n(),registry=registryFor(s);
    const a=CinnaMetrics.defaultPanelMetric("memory.used.percent"),b=CinnaMetrics.defaultPanelMetric("memory.used-total");
    const text=CinnaMetrics.formatTooltipSummary(s,opts,[a,b],registry,i18n,{version:"x",refreshInterval:5});
    assert(text.includes("Uso de RAM (%): 75%"));
    assert(text.includes("RAM usada / total:"));
  });

  test("Tooltip numbers exact duplicate labels instead of producing ambiguous rows", () => {
    const s=snapshot(),i18n=new CinnaMetrics.I18n(),registry=registryFor(s);
    const a={...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),uid:"dup-a",label:"CPU custom"};
    const b={...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),uid:"dup-b",label:"CPU custom"};
    const text=CinnaMetrics.formatTooltipSummary(s,opts,[a,b],registry,i18n,{version:"x",refreshInterval:5});
    assert(text.includes("CPU custom: 50%"));
    assert(text.includes("CPU custom #2: 50%"));
  });

  test("Visible panel tooltip survives metric-driven applet reallocations while hovered", async () => {
    const applet=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,91); await flush();
    const app=applet as any; app.loop.stop(); const tip=app._applet_tooltip; app.actor.has_pointer=true; tip.visible=true; tip.mousePosition=[20,20];
    const shows=MockNative.tooltipShows; app.actor.emit("notify::allocation",null); drainNativeIdle();
    eq(tip.visible,true); assert(MockNative.tooltipShows>shows);
    tip.visible=true; app.actor.emit("notify::allocation",null); app.actor.has_pointer=false; drainNativeIdle(); eq(tip.visible,false);
    applet.on_applet_removed_from_panel(); await flush();
  });
  test("Global precision profile updates inherited panel values without new hardware reads", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,211);await flush();
    a.receive(snapshot(42.14,[reading(42.14)]));
    const byMetric=(id:string)=>a.panelView.cells.find((cell:any)=>cell.config.metric===id).label.get_text();
    eq(byMetric("cpu.total.usage"),"42%");eq(byMetric("temperature.cpu.average"),"42 °C");
    const reads=MockNative.reads;a.settings.externalChange("precision-profile","high");
    eq(byMetric("cpu.total.usage"),"42.14%");eq(byMetric("temperature.cpu.average"),"42.14 °C");eq(MockNative.reads,reads);
    a.on_applet_removed_from_panel();await flush();
  });

  test("Alert preference changes re-evaluate the current snapshot without new hardware reads or a fake spike", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,212);await flush();
    a.receive(cpuSnapshot(72,5));const reads=MockNative.reads;
    const cell=a.panelView.cells.find((item:any)=>item.config.metric==="cpu.total.usage");
    assert(cell.label.styleClasses.has("cinnametrics-alert-attention"));
    a.settings.externalChange("alerts-enabled",false);eq(MockNative.reads,reads);assert(!cell.label.styleClasses.has("cinnametrics-alert-attention"));
    assert(!cell.label.styleClasses.has("cinnametrics-alert-spike"));
    a.settings.externalChange("alerts-enabled",true);eq(MockNative.reads,reads);assert(cell.label.styleClasses.has("cinnametrics-alert-attention"));
    a.on_applet_removed_from_panel();await flush();
  });

  test("System reduced-motion preference suppresses sudden-change pulses but keeps level colors", async () => {
    MockNative.animationsEnabled=false;
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,213);await flush();a.loop.stop();
    a.receive(cpuSnapshot(12,0));a.receive(cpuSnapshot(40,5));
    const cell=a.panelView.cells.find((item:any)=>item.config.metric==="cpu.total.usage");
    assert(!cell.label.styleClasses?.has("cinnametrics-alert-spike"));
    a.receive(cpuSnapshot(72,10));assert(cell.label.styleClasses.has("cinnametrics-alert-attention"));
    a.on_applet_removed_from_panel();await flush();MockNative.animationsEnabled=true;
  });

  test("Applet appearance and theme changes never initiate new hardware reads", async () => {
    const applet=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,1);await flush();
    const app=applet as any;applet.on_applet_clicked();app.metricsMenu.coreMenu.open();
    const reads=MockNative.reads,actors=MockNative.actors,destroyed=MockNative.destroyed;
    app.iconSource="system";app.onSettingsChanged("icon-source");
    app.panelLabels=true;app.onSettingsChanged("panel-labels");
    app.panelLabels=false;app.onSettingsChanged("panel-labels");
    MockNative.textureCache.emit("icon-theme-changed");applet.on_panel_icon_size_changed();await flush();
    eq(MockNative.reads,reads);eq(MockNative.actors,actors);eq(MockNative.destroyed,destroyed);
    assert(app.metricsMenu.menu.isOpen&&app.metricsMenu.coreMenu.isOpen);
    applet.on_applet_removed_from_panel();await flush();eq(MockNative.textureCache.listeners.size,0);eq(MockNative.timers.size,0);
  });

  test("Applet settings can add and reorder independent dynamic metrics without sampling", async () => {
    const applet=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,7);await flush();const app=applet as any;
    const reads=MockNative.reads;const start=app.layout().length;app.togglePanelMetric("memory.total.bytes");
    eq(app.layout().length,start+1);eq(app.layout()[start].metric,"memory.total.bytes");eq(MockNative.reads,reads);
    const reordered=[app.layout()[start],...app.layout().slice(0,start)];app.settings.externalChange("panel-layout",reordered);
    eq(app.layout()[0].metric,"memory.total.bytes");eq(MockNative.reads,reads);applet.on_applet_removed_from_panel();await flush();
  });

  test("Broken icon rendering falls back to text without interrupting dynamic metric updates", () => {
    const s=snapshot(),service=iconService(),registry=registryFor(s),panel=new CinnaMetrics.PanelView(service,registry,new CinnaMetrics.I18n());MockNative.failIconSets=true;
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")];panel.update(s,opts,appearance,layout);
    const cell=(panel as any).cells[0];assert(!cell.icon.visible);assert(cell.label.get_text().startsWith("CPU "));
    MockNative.failIconSets=false;const next=snapshot(44);registry.update(next,opts,new CinnaMetrics.I18n());panel.update(next,opts,appearance,layout);
    eq(cell.label.get_text(),"CPU 44%");panel.destroy();service.dispose();
  });
  test("Theme refresh permits retry after a previous rendering error", () => {
    const service=iconService(),icon=service.create();MockNative.failIconSets=true;
    eq(service.apply(icon,"cpu",appearance,16,true),false);MockNative.failIconSets=false;
    eq(service.apply(icon,"cpu",appearance,16,true),false);
    MockNative.textureCache.emit("icon-theme-changed");eq(service.apply(icon,"cpu",appearance,16,true),true);
    icon.destroy();service.dispose();
  });
  // v0.5.0: native activation semantics, one settings store, end-user operations.
  const mouseEvent = (button = 1): any => ({type: () => imports.gi.Clutter.EventType.BUTTON_RELEASE, get_button: () => button});
  const keyEvent = (key: number): any => ({type: () => imports.gi.Clutter.EventType.KEY_PRESS,
    get_key_symbol: () => key, get_button: () => { throw new Error("Keyboard event used as a mouse event"); }});
  const activeOrder = (layout: readonly CinnaMetrics.PanelMetricConfig[]): string => layout.filter(r=>r.enabled).map(r=>r.metric).join();
  function clickRow(m: any, id: string): void { m.rows.get(id).item.actor.emit("button-release-event",mouseEvent()); }

  test("Popup activation order is RAM, temperature, CPU, without fixed grouping", () => {
    let layout: readonly CinnaMetrics.PanelMetricConfig[] = [];
    for (const metric of ["memory.used.percent","temperature.cpu.average","cpu.total.usage"]) layout=CinnaMetrics.toggleMetricInLayout(layout,metric);
    eq(activeOrder(layout),"memory.used.percent,temperature.cpu.average,cpu.total.usage");
  });
  test("Hide then re-enable moves to end and preserves all per-item customization", () => {
    const ram={...CinnaMetrics.defaultPanelMetric("memory.used.bytes"),label:"RAM U",labelMode:1 as const,format:8 as const,precision:3,icon:3 as const};
    let layout:readonly CinnaMetrics.PanelMetricConfig[]=[ram,CinnaMetrics.defaultPanelMetric("cpu.total.usage")];
    layout=CinnaMetrics.toggleMetricInLayout(layout,ram.metric);eq(layout.length,2);assert(!layout[0].enabled);
    layout=CinnaMetrics.toggleMetricInLayout(layout,ram.metric);eq(layout[1].uid,ram.uid);eq(JSON.stringify(layout[1]),JSON.stringify(ram));
    eq(activeOrder(layout),"cpu.total.usage,memory.used.bytes");
  });
  test("Imported duplicate metrics toggle together but retain separate formats", () => {
    let layout:readonly CinnaMetrics.PanelMetricConfig[]=[{...CinnaMetrics.defaultPanelMetric("memory.used.bytes"),format:8},
      {...CinnaMetrics.defaultPanelMetric("memory.used.bytes"),format:3}];
    layout=CinnaMetrics.toggleMetricInLayout(layout,"memory.used.bytes");eq(CinnaMetrics.pinnedMetricIds(layout).size,0);
    layout=CinnaMetrics.toggleMetricInLayout(layout,"memory.used.bytes");eq(layout.length,2);eq(layout[0].format,8);eq(layout[1].format,3);
  });
  test("Layout limit does not silently evict existing items", () => {
    const layout=Array.from({length:64},(_,i)=>CinnaMetrics.defaultPanelMetric(`test.${i}`));
    eq(JSON.stringify(CinnaMetrics.toggleMetricInLayout(layout,"new")),JSON.stringify(layout));
  });
  test("Normalization of duplicate long UIDs is stable on repeated saves", () => {
    const row={...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),uid:"x".repeat(120)};
    const normalized=CinnaMetrics.normalizePanelLayout([row,row,row]);
    eq(new Set(normalized.map(r=>r.uid)).size,3);assert(normalized.every(r=>r.uid.length<=120));
    eq(JSON.stringify(CinnaMetrics.normalizePanelLayout(normalized)),JSON.stringify(normalized));
  });
  test("Missing UIDs migrate without losing intentionally hidden items", () => {
    const row={metric:"cpu.total.usage",enabled:false,label:"Core",showLabel:true,icon:2,format:1,precision:1};
    const normalized=CinnaMetrics.normalizePanelLayout([row]);eq(normalized[0].labelMode,1);eq(normalized[0].enabled,false);eq(normalized[0].icon,2);
    eq(JSON.stringify(CinnaMetrics.normalizePanelLayout(normalized)),JSON.stringify(normalized));
  });
  test("Reordering stable UIDs moves existing actors instead of reallocating", () => {
    const layout=legacyLayout();const {service,panel}=dynamicPanel(snapshot(),layout);
    const cells=(panel as any).cells.slice(),before=[MockNative.actors,MockNative.destroyed].join();
    panel.update(snapshot(),opts,appearance,[layout[2],layout[1],layout[0],...layout.slice(3)]);
    eq((panel as any).cells[0],cells[2]);eq(panel.actor.children[1],cells[2].box);
    eq([MockNative.actors,MockNative.destroyed].join(),before);panel.destroy();service.dispose();
  });
  test("Editing label and icon reuses the same stable panel actor", () => {
    const layout=[CinnaMetrics.defaultPanelMetric("cpu.total.usage")],{service,panel}=dynamicPanel(snapshot(),layout);
    const cell=(panel as any).cells[0],actors=MockNative.actors;
    panel.update(snapshot(),opts,appearance,[{...layout[0],label:"Custom",labelMode:1,icon:3}]);
    eq((panel as any).cells[0],cell);eq(MockNative.actors,actors);eq(cell.label.get_text(),"Custom 50%");assert(!cell.icon.visible);
    panel.destroy();service.dispose();
  });
  for (const source of ["applet","system","none"] as const) {
    for (const override of [0,1,2,3] as const) {
      test(`Icon inheritance matrix: global=${source}, item=${override}`, () => {
        MockNative.themeIcons=new Set(["cpu-symbolic"]);
        const layout=[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),icon:override}];
        const {service,panel}=dynamicPanel(snapshot(),layout,{...appearance,iconSource:source});
        const icon=(panel as any).cells[0].icon;
        const visible=override===1||override===2||(override===0&&source!=="none");eq(icon.visible,visible);
        if(visible){const themed=override===2||(override===0&&source==="system");eq(Boolean(icon.gicon.name),themed);}
        panel.destroy();service.dispose();MockNative.themeIcons=new Set();
      });
    }
  }
  test("Global no-icons does not even probe the icon theme", () => {
    const before=MockNative.themeLookups;
    const {service,panel}=dynamicPanel(snapshot(),legacyLayout(),{...appearance,iconSource:"none"});
    eq(MockNative.themeLookups,before);panel.destroy();service.dispose();
  });
  test("Metrics without icons keep an identifying label unless explicitly hidden", () => {
    const layout=[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),icon:3 as const}];
    const {service,panel}=dynamicPanel(snapshot(),layout,{...appearance,iconSource:"none"});
    eq((panel as any).cells[0].label.get_text(),"CPU 50%");
    panel.update(snapshot(),opts,{...appearance,iconSource:"none"},[{...layout[0],labelMode:2}]);
    eq((panel as any).cells[0].label.get_text(),"50%");
    panel.destroy();service.dispose();
  });
  test("Forced icon remains visible even under the legacy text display mode", () => {
    const layout=[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),icon:1 as const}];
    const {service,panel}=dynamicPanel(snapshot(),layout,{...appearance,iconSource:"none",panelStyle:"text"});
    assert((panel as any).cells[0].icon.visible);panel.destroy();service.dispose();
  });
  test("Individual hide-label overrides global show-label without forcing a prefix", () => {
    const layout=[{...CinnaMetrics.defaultPanelMetric("cpu.total.usage"),labelMode:2 as const,icon:3 as const}];
    const {service,panel}=dynamicPanel(snapshot(),layout,{...appearance,panelStyle:"icons-labels"});
    eq((panel as any).cells[0].label.get_text(),"50%");panel.destroy();service.dispose();
  });
  test("Incompatible byte-to-percent format is refused rather than inventing a percentage", () => {
    const s=snapshot(),registry=registryFor(s),i18n=new CinnaMetrics.I18n();
    const readings=CinnaMetrics.dynamicPanelReadings(s,opts,[{...CinnaMetrics.defaultPanelMetric("memory.used.bytes"),format:1}],registry,i18n);
    assert(!readings[0].value.includes("%"));assert(readings[0].value.includes("MiB"));
  });
  test("Missing registry metric uses a friendly placeholder, not its technical ID", () => {
    const s=snapshot(),readings=CinnaMetrics.dynamicPanelReadings(s,opts,[CinnaMetrics.defaultPanelMetric("secret.technical.id")],registryFor(s),new CinnaMetrics.I18n());
    assert(!readings[0].prefix.includes("secret."));eq(readings[0].value,"N/D");
  });
  test("Native pointer activation toggles the whole popup row exactly once", () => {
    let n=0;const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,()=>n++);
    m.receive(snapshot(),opts);m.toggle();clickRow(m,"cpu");eq(n,1);assert(m.menu.isOpen);m.destroy();
  });
  test("Enter and Space activate metrics without treating keyboard events as mouse events", () => {
    let n=0;const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,()=>n++);
    m.receive(snapshot(),opts);m.toggle();const row=(m as any).rows.get("cpu");
    row.item.actor.emit("key-press-event",keyEvent(65293));row.item.actor.emit("key-press-event",keyEvent(32));
    eq(n,2);assert(m.menu.isOpen);m.destroy();
  });
  test("Secondary and middle mouse buttons do not change panel membership", () => {
    let n=0;const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,()=>n++);
    m.receive(snapshot(),opts);m.toggle();const row=(m as any).rows.get("cpu");
    row.item.actor.emit("button-release-event",mouseEvent(3));row.item.actor.emit("button-release-event",mouseEvent(2));
    eq(n,0);assert(m.menu.isOpen);m.destroy();
  });
  test("Deep sensor activation preserves every ancestor submenu and its scroll", () => {
    const toggled:string[]=[];const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,id=>toggled.push(id));
    m.receive(snapshot(),opts);m.toggle();const hardware=(m as any).groups.get("hardware-devices").item.menu;
    const chip=(m as any).groups.get("hw:coretemp:device").item.menu;hardware.open();chip.open();chip.scroll=51;
    const raw=[...(m as any).rows.values()].find((r:any)=>r.metricId==="sensor:cpu") as any;assert(raw);
    const before=[MockNative.actors,MockNative.destroyed,MockNative.removeAll].join();raw.item.actor.emit("button-release-event",mouseEvent());
    eq(toggled.join(),"sensor:cpu");assert(m.menu.isOpen&&hardware.isOpen&&chip.isOpen);eq(chip.scroll,51);
    eq([MockNative.actors,MockNative.destroyed,MockNative.removeAll].join(),before);m.destroy();
  });
  test("Native mock actually closes a menu on ordinary activation (negative control)", () => {
    const m=new imports.ui.applet.AppletPopupMenu();const item=new imports.ui.popupMenu.PopupMenuItem("Action");
    m.addMenuItem(item);m.open();item.activate(mouseEvent());eq(m.isOpen,false);m.destroy();
  });
  test("Read-only popup setting disables activation and restores it without recreation", () => {
    let n=0;const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,()=>n++);
    m.receive(snapshot(),opts);m.toggle();const before=MockNative.actors;
    m.setInteraction({...CinnaMetrics.DEFAULT_POPUP_INTERACTION,clickToggle:false});clickRow(m,"cpu");eq(n,0);
    m.setInteraction(CinnaMetrics.DEFAULT_POPUP_INTERACTION);clickRow(m,"cpu");eq(n,1);eq(MockNative.actors,before);m.destroy();
  });
  test("Membership mark is inside the value row and can hide independently of clicks", () => {
    const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,()=>{});
    m.receive(snapshot(),opts);m.toggle();const row=(m as any).rows.get("ram");
    assert(row.item.actors[0].children.includes(row.pinLabel));
    m.setPinnedMetrics(new Set(["memory.used.percent"]));eq(row.pinLabel.get_text(),"\u2713");
    m.setInteraction({...CinnaMetrics.DEFAULT_POPUP_INTERACTION,showStatus:false});eq(row.pinLabel.visible,false);assert(row.item.actor.reactive);m.destroy();
  });
  test("Read-only rows reserve the membership column so every value ends at the same edge", () => {
    const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,()=>{});
    m.receive(snapshot(),opts);m.toggle();const row=(m as any).rows.get("interface");
    assert(!row.metricId);assert(row.pinLabel);eq(row.item.actors[0].children.at(-1),row.pinLabel);
    eq(row.pinLabel.get_text(),"");assert(row.pinLabel.visible!==false);assert(row.pinLabel.style_class.includes("cinnametrics-selection"));
    m.setInteraction({...CinnaMetrics.DEFAULT_POPUP_INTERACTION,showStatus:false});eq(row.pinLabel.visible,false,"no empty column without marks");
    m.setInteraction(CinnaMetrics.DEFAULT_POPUP_INTERACTION);eq(row.pinLabel.visible,true);m.destroy();
    const plain=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{});
    plain.receive(snapshot(),opts);assert(!(plain as any).rows.get("interface").pinLabel);plain.destroy();
  });
  test("Expandable groups finish with an exact arrow angle after Cinnamon's animation", () => {
    const m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},undefined,appearance,()=>{});
    m.receive(snapshot(),opts);m.toggle();const item=(m as any).groups.get("cores").item;
    // Cinnamon derives the angle from the animated height, whose last frame may lag.
    item._triangle.rotation_angle_z=84.8;item.menu.open(true);eq(item._triangle.rotation_angle_z,90);
    item._triangle.rotation_angle_z=3.8;item.menu.close(true);eq(item._triangle.rotation_angle_z,0);
    item.menu.actor.get_direction=()=>imports.gi.St.TextDirection.RTL;
    item._triangle.rotation_angle_z=-84.8;item.menu.open(true);eq(item._triangle.rotation_angle_z,-90);m.destroy();
  });
  test("Popup main RAM and temperature map to the default layout metric IDs", () => {
    const m=menu();eq((m as any).rows.get("ram").metricId,"memory.used.percent");
    eq((m as any).rows.get("cpu-temp-average").metricId,"temperature.cpu.average");
    eq((m as any).rows.get("cpu-temp-selected").metricId,"temperature.selected");m.destroy();
  });
  test("Native settings.setValue writes once and deliberately does NOT call its binding", () => {
    const owner:any={};const settings=new imports.ui.settings.AppletSettings(owner);let n=0;
    settings.bind("panel-labels","labels",()=>n++);const before=MockNative.settingsWrites;
    settings.setValue("panel-labels",true);eq(n,0);eq(owner.labels,true);eq(MockNative.settingsWrites,before+1);
    settings.externalChange("panel-labels",false);eq(n,1);eq(owner.labels,false);settings.finalize();
  });
  test("Applet migrates persisted kernel disk metric ids to discovered stable ids", async () => {
    const oldMetric=CinnaMetrics.metricIdForStorageDevice("sda","read.rate"),row=CinnaMetrics.defaultPanelMetric(oldMetric);
    MockNative.settingsSeed={"panel-layout-version":2,"panel-layout":[row]};
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,301);await flush();
    const s:any=snapshot();s.storage={...storageFixture(),devices:[{major:8,minor:0,name:"sda",stableId:"by-id:wwn-persisted",readBytesPerSecond:1,writeBytesPerSecond:2,readsPerSecond:1,writesPerSecond:1,utilizationPercent:1,readBytesTotal:100,writeBytesTotal:200}]};
    a.receive(s);const expected=CinnaMetrics.metricIdForStorageDevice("by-id:wwn-persisted","read.rate");
    eq(a.layout()[0].metric,expected);eq(a.settings.getValue("panel-layout")[0].metric,expected);a.on_applet_removed_from_panel();await flush();
  });
  test("Complete applet: popup click -> settings -> visible panel in activation order", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,30);await flush();
    a.receive(snapshot());a.on_clear_panel_layout();a.on_applet_clicked();
    const menuBefore=MockNative.removeAll,reads=MockNative.reads;
    const writes=MockNative.keyWrites.get("panel-layout")||0;
    for(const row of ["ram","cpu-temp-selected","cpu"]) clickRow(a.metricsMenu,row);
    eq(activeOrder(a.layout()),"memory.used.percent,temperature.selected,cpu.total.usage");
    eq(a.panelView.cells.map((c:any)=>c.config.metric).join(),activeOrder(a.layout()));
    eq((MockNative.keyWrites.get("panel-layout")||0)-writes,3);eq(MockNative.reads,reads);eq(MockNative.removeAll,menuBefore);
    assert(a.metricsMenu.menu.isOpen);a.on_applet_removed_from_panel();await flush();
  });
  test("External preferences reorder is reflected by panel actors and popup marks", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,31);await flush();a.receive(snapshot());a.on_applet_clicked();
    const layout=a.layout(),reordered=[layout[1],{...layout[0],enabled:false},...layout.slice(2)];
    const reads=MockNative.reads,writes=MockNative.settingsWrites;
    a.settings.externalChange("panel-layout",reordered);
    eq(a.panelView.cells[0].config.metric,"memory.used.percent");
    eq(a.metricsMenu.rows.get("cpu").pinLabel.get_text(),"+");assert(a.metricsMenu.menu.isOpen);
    eq(MockNative.reads,reads);eq(MockNative.settingsWrites,writes);a.on_applet_removed_from_panel();await flush();
  });
  test("Native settings catalog contains safe kind-specific editor choices", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,32);await flush();a.receive(snapshot());
    const catalog=a.settings.getValue("metric-catalog");const ram=catalog.find((r:any)=>r.id==="memory.used.bytes");
    eq(catalog.every((r:any)=>typeof r.group==="string"&&r.group.length>0),true,"the organizer also searches by group");
    assert(ram);eq(ram.kind,"bytes");eq(CinnaMetrics.compatibleMetricFormats(ram.kind).join(),"0,2,3,4,8,9");assert(!("value" in ram));
    a.on_applet_removed_from_panel();await flush();
  });
  test("Migration v1 preserves metric order, hidden items, labels and individual icons", async () => {
    MockNative.settingsSeed={"panel-layout-version":1,"panel-style":"text","panel-layout":[
      {metric:"memory.total.bytes",enabled:true,label:"Total",showLabel:true,icon:2,format:8,precision:2},
      {metric:"cpu.total.usage",enabled:false,label:"",showLabel:false,icon:3,format:1,precision:0}]};
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,33);await flush();
    eq(a.panelLayoutVersion,4);eq(a.iconSource,"none");eq(a.panelLabels,true);eq(a.layout()[0].metric,"memory.total.bytes");
    eq(a.layout()[0].labelMode,1);eq(a.layout()[0].icon,2);eq(a.layout()[1].enabled,false);const n=MockNative.settingsWrites;
    a.migratePanelLayout();eq(MockNative.settingsWrites,n);a.on_applet_removed_from_panel();await flush();
  });
  test("v2 stock applet layout upgrades selected temperature to average CPU temperature", async () => {
    const old=["cpu.total.usage","memory.used.percent","temperature.selected","network.selected.download","network.selected.upload"]
      .map((metric,i)=>({...CinnaMetrics.defaultPanelMetric(metric),uid:`old-${i}`,precision:0}));
    MockNative.settingsSeed={"panel-layout-version":2,"panel-layout":old};
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,330);await flush();
    eq(a.panelLayoutVersion,4);eq(a.layout()[2].metric,"temperature.cpu.average");eq(a.layout()[2].precision,-1);
    a.on_applet_removed_from_panel();await flush();
  });
  test("v2 customized selected-temperature layout is preserved during v3 migration", async () => {
    const row={...CinnaMetrics.defaultPanelMetric("temperature.selected"),uid:"custom-temp",label:"Package",labelMode:1 as const,showLabel:true,precision:2};
    MockNative.settingsSeed={"panel-layout-version":2,"panel-layout":[row]};
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,331);await flush();
    eq(a.panelLayoutVersion,4);eq(a.layout()[0].metric,"temperature.selected");eq(a.layout()[0].precision,2);
    a.on_applet_removed_from_panel();await flush();
  });
  test("v3 layouts migrate former default precisions to global inheritance without changing custom precision", async () => {
    const old=[
      {...CinnaMetrics.defaultPanelMetric("temperature.cpu.average"),uid:"p0",precision:0},
      {...CinnaMetrics.defaultPanelMetric("cpu.frequency.average"),uid:"p1",precision:2},
      {...CinnaMetrics.defaultPanelMetric("memory.used.percent"),uid:"p2",precision:2}];
    MockNative.settingsSeed={"panel-layout-version":3,"panel-layout":old};
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,332);await flush();
    eq(a.panelLayoutVersion,4);eq(a.layout()[0].precision,-1);eq(a.layout()[1].precision,-1);eq(a.layout()[2].precision,2);
    a.on_applet_removed_from_panel();await flush();
  });
  test("Fully migrated empty layout remains empty on startup", async () => {
    MockNative.settingsSeed={"panel-layout-version":4,"panel-layout":[]};
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,34);await flush();
    eq(a.layout().length,0);eq(a.panelView.placeholder.get_text(),"CinnaMetrics");a.on_applet_removed_from_panel();await flush();
  });
  test("Separate instances cannot overwrite each other's metric layouts", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,35);
    const b:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,36);await flush();
    const original=JSON.stringify(b.layout());a.on_clear_panel_layout();eq(JSON.stringify(b.layout()),original);
    a.on_applet_removed_from_panel();b.on_applet_removed_from_panel();await flush();
  });
  test("Popup footer opens the settings tab for this instance without sampling", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,37);await flush();a.on_applet_clicked();
    const reads=MockNative.reads;a.metricsMenu.configureItem.activate(mouseEvent());eq(a.configuredTab,0);eq(MockNative.reads,reads);
    a.on_applet_removed_from_panel();await flush();
  });


  test("CPU system extras parse frequency, load average and uptime", async () => {
    const r=new Reader();r.files.set("/proc/stat",cpuA);r.files.set("/proc/loadavg","1.25 0.75 0.50 2/100 42\n");
    r.files.set("/proc/uptime","93784.50 123.0\n");r.files.set("/proc/cpuinfo","processor : 0\ncpu MHz : 3200.000\n\nprocessor : 1\ncpu MHz : 2800.000\n");
    const c=await new CinnaMetrics.CpuProvider(r).sample();assert(c);near(c.frequencyAverageMHz??null,3000);near(c.load1??null,1.25);near(c.load5??null,.75);near(c.load15??null,.5);near(c.uptimeSeconds??null,93784.5);
    near(c.cores[0].frequencyMHz??null,3200);near(c.cores[1].frequencyMHz??null,2800);
  });
  test("CPU frequencies are read before any other provider can raise them", async () => {
    const r=new Reader();r.files.set("/proc/stat",cpuA);
    for (const id of [0,1]) r.files.set(`/sys/devices/system/cpu/cpu${id}/cpufreq/scaling_cur_freq`,"1400000\n");
    const s=await new CinnaMetrics.SensorManager(r).sample();near(s.cpu!.frequencyAverageMHz??null,1400);
    const last=Math.max(...r.reads.map((path,i)=>path.endsWith("/scaling_cur_freq")?i:-1));
    assert(last>0);
    for (const path of r.reads.slice(0,last)) assert(path==="/proc/stat"||path.includes("/cpufreq/"),`read before the frequencies: ${path}`);
    assert(!r.reads.includes("/proc/cpuinfo"),"the fallback is not read when sysfs answers");
  });
  test("GPU names come from udev's database and drop chip codes and computer models", () => {
    const n=CinnaMetrics.gpuModelName;
    eq(n("GT218 [GeForce 210]","NVIDIA"),"NVIDIA GeForce 210");
    eq(n("Wani [Radeon R5/R6/R7 Graphics] (Radeon R7 Graphics)","AMD"),"AMD Radeon R7 Graphics");
    eq(n("Raptor Lake-P [UHD Graphics]","Intel"),"Intel UHD Graphics");
    eq(n("TU117M [GeForce GTX 1650 Mobile / Max-Q]","NVIDIA"),"NVIDIA GeForce GTX 1650 Mobile / Max-Q");
    eq(n("WhiskeyLake-U GT2 [UHD Graphics 620] (ThinkPad T480)","Intel"),"Intel UHD Graphics 620","a computer model is not a GPU name");
    eq(n("Raphael","AMD"),"AMD Raphael");eq(n("Alder Lake-P Integrated Graphics Controller","Intel"),"Intel Alder Lake-P Integrated Graphics Controller");
    eq(n("Virtio 1.0 GPU","0x1af4"),"Virtio 1.0 GPU","unknown vendor ids are not shown");
    for (const empty of [null,undefined,""," "]) eq(n(empty,"AMD"),null);
  });
  test("GPU without a database name stays generic; identical cards stay distinguishable", async () => {
    const r=new Reader(),card=(id:number,pci:string,model:string|null)=>{
      const base=`/sys/class/drm/card${id}/device`;r.files.set(`${base}/vendor`,"0x1002\n");
      r.files.set(`${base}/uevent`,`DRIVER=amdgpu\nPCI_SLOT_NAME=${pci}\n`);r.files.set(`${base}/gpu_busy_percent`,"5\n");
      if(model)r.files.set(`/run/udev/data/+pci:${pci}`,`I:1\nE:ID_VENDOR_FROM_DATABASE=AMD\nE:ID_MODEL_FROM_DATABASE=${model}\n`);};
    r.dirs.set("/sys/class/drm",["card0","card1","card2"]);
    card(0,"0000:01:00.0",null);card(1,"0000:02:00.0","Navi 31 [Radeon RX 7900 XTX]");card(2,"0000:03:00.0","Navi 31 [Radeon RX 7900 XTX]");
    const g=await new CinnaMetrics.GpuProvider(r).sample();
    eq(g!.devices.map(d=>d.name).join("|"),"AMD card0|AMD Radeon RX 7900 XTX (card1)|AMD Radeon RX 7900 XTX (card2)");
  });
  test("Impossible fam15h package power is not listed; plausible power still is", async () => {
    const sample=async(chip:string,microwatts:string)=>{const r=new Reader();r.dirs.set("/sys/class/hwmon",["hwmon1"]);
      r.dirs.set("/sys/class/hwmon/hwmon1",["name","power1_input","power1_average","power1_crit"]);
      r.files.set("/sys/class/hwmon/hwmon1/name",chip+"\n");r.files.set("/sys/class/hwmon/hwmon1/power1_input",microwatts+"\n");
      r.files.set("/sys/class/hwmon/hwmon1/power1_average",microwatts+"\n");r.files.set("/sys/class/hwmon/hwmon1/power1_crit","64999603\n");
      return (await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample()).sensors.map(x=>x.value).join();};
    eq(await sample("fam15h_power","27671"),"");eq(await sample("fam15h_power","246368"),"","full load on the broken channel");
    eq(await sample("fam15h_power","18500000"),"18.5");eq(await sample("nvme","27671"),"0.027671","low power is normal elsewhere");
  });
  test("Device-mapper volumes get a readable name instead of dm-0 or luks-<uuid>", () => {
    const i18n=new CinnaMetrics.I18n(),luks="luks-e2285916-4380-40f8-b652-ecdd9c682e62";
    const title=(name:string,displayName:string|null,paths:string[]=[])=>CinnaMetrics.storageDeviceTitle({name,displayName} as any,
      {root:null,devices:[],mounts:paths.map(path=>({path,deviceName:name}))} as any,i18n);
    eq(title("dm-0",luks,["/media/mint/BACKUP"]),"BACKUP (dm-0)");eq(title("dm-0",luks,["/run/media/ana/Meus Dados"]),"Meus Dados (dm-0)");
    eq(title("dm-0",luks,["/home","/"]),"/ (dm-0)","encrypted system disk");
    eq(title("dm-0",luks),`${i18n.tr("Encrypted volume")} (dm-0)`,"unlocked but not mounted");
    eq(title("dm-1","vg-root",["/"]),"vg-root (dm-1)","a human mapper name is kept");eq(title("dm-2",null),"dm-2");eq(title("sdb1",null,["/media/a/X"]),"sdb1");
    const reg=new CinnaMetrics.MetricRegistry(),s:any=snapshot();
    const device={major:252,minor:0,name:"dm-0",displayName:luks,stableId:"by-id:dm-uuid-X",readBytesPerSecond:0,writeBytesPerSecond:0,readsPerSecond:0,writesPerSecond:0,utilizationPercent:0};
    s.storage={root:null,devices:[device],mounts:[]};reg.update(s,opts,i18n);
    const labels=()=>reg.getAll().map(d=>d.label).join("|");assert(labels().includes(i18n.tr("Encrypted volume")));
    s.storage={...s.storage,mounts:[{path:"/media/mint/DATA",deviceName:"dm-0",source:null,fsType:"exfat",totalBytes:1,usedBytes:1,freeBytes:0,usedPercent:1}]};
    reg.update(s,opts,i18n);assert(labels().includes("DATA (dm-0)"),"renamed once mounted");assert(!labels().includes("luks-"));
  });
  test("Wireless parser normalizes dBm and link quality", () => {
    const w=CinnaMetrics.parseProcNetWireless("Inter-| sta\n face | qual level noise\n wlp2s0: 0000 49. -51. -256 0 0 0 0 0 0\n").get("wlp2s0");
    assert(w);near(w.signalDbm,-51);near(w.qualityPercent,70);
    const none=CinnaMetrics.parseProcNetWireless("Inter-| sta\n face | qual level noise\n wlp2s0: 0000 0 0 0 0 0 0 0 0 0\n").get("wlp2s0");
    assert(none);eq(none.signalDbm,null,"0 is WEXT 'no measurement', never 0 dBm");eq(none.qualityPercent,null);
    const legacy=CinnaMetrics.parseProcNetWireless("wlan0: 0000 40. 190. 0\n").get("wlan0");assert(legacy);near(legacy.signalDbm,-66);
  });
  test("Network and battery state labels are translated", () => {
    const i18n=new CinnaMetrics.I18n();
    for (const state of ["up","down","unknown","dormant","lowerlayerdown","testing"]) assert(i18n.networkState(state)!==state,`network ${state} has a label`);
    eq(i18n.networkState("weird"),"weird");
  });
  test("Network provider marks WEXT Wi-Fi quality as estimated", async () => {
    const r=new Reader();r.files.set("/proc/net/dev",netText("wlp2s0"));r.files.set("/proc/net/wireless","Inter-| sta\n face | qual level noise\n wlp2s0: 0000 49. -51. -256 0 0 0 0 0 0\n");
    r.files.set("/sys/class/net/wlp2s0/operstate","up\n");r.files.set("/sys/class/net/wlp2s0/ifindex","3\n");r.links.set("/sys/class/net/wlp2s0/phy80211","/sys/class/ieee80211/phy0");
    const n=await new CinnaMetrics.NetworkProvider(r).sample("iface:wlp2s0");assert(n);eq(n.interfaces[0].wirelessQualityEstimated,true);near(n.interfaces[0].wirelessQualityPercent!,70);
  });
  test("Extended hwmon units normalize voltage current power energy and frequency", () => {
    near(CinnaMetrics.parseHwmonValue("voltage","12000")!,12);near(CinnaMetrics.parseHwmonValue("current","2500")!,2.5);
    near(CinnaMetrics.parseHwmonValue("power","65000000")!,65);near(CinnaMetrics.parseHwmonValue("energy","7200000000")!,7200);
    near(CinnaMetrics.parseHwmonValue("frequency","2400000000")!,2400);
    eq(CinnaMetrics.sensorIndexFromInputName("power1_input")!.kind,"power");eq(CinnaMetrics.sensorIndexFromInputName("in3_input")!.kind,"voltage");
  });
  test("Battery provider derives energy power health and time from standard power_supply", async () => {
    const r=new Reader(),base="/sys/class/power_supply/BAT0";r.dirs.set("/sys/class/power_supply",["AC","BAT0"]);
    r.files.set("/sys/class/power_supply/AC/type","Mains\n");r.files.set(`${base}/type`,"Battery\n");
    const f:Record<string,string>={status:"Discharging\n",capacity:"80\n",energy_now:"40000000\n",energy_full:"50000000\n",energy_full_design:"55000000\n",power_now:"10000000\n",voltage_now:"12000000\n",current_now:"833333\n",cycle_count:"120\n",manufacturer:"Example\n",model_name:"Pack 1\n"};
    for(const [k,v] of Object.entries(f))r.files.set(`${base}/${k}`,v);
    const b=await new CinnaMetrics.BatteryProvider(r).sample();assert(b&&b.batteries.length===1);const x=b.batteries[0];near(x.capacityPercent!,80);near(x.energyNowWh!,40);near(x.powerWatts!,10);near(x.healthPercent!,50/55*100);near(x.timeToEmptySeconds!,14400);eq(x.cycleCount,120);
  });
  test("Generic DRM GPU provider reads AMD utilization VRAM clocks and hwmon", async () => {
    const r=new Reader();r.dirs.set("/sys/class/drm",["card0","card0-DP-1"]);const b="/sys/class/drm/card0/device";
    r.files.set(`${b}/vendor`,"0x1002\n");r.files.set(`${b}/uevent`,"DRIVER=amdgpu\nPCI_SLOT_NAME=0000:03:00.0\n");
    r.files.set(`${b}/gpu_busy_percent`,"37\n");r.files.set(`${b}/mem_info_vram_used`,String(2*1024**3));r.files.set(`${b}/mem_info_vram_total`,String(8*1024**3));
    r.files.set(`${b}/pp_dpm_sclk`,"0: 500Mhz\n1: 2200Mhz *\n");r.files.set(`${b}/pp_dpm_mclk`,"0: 96Mhz\n1: 1000Mhz *\n");
    r.dirs.set(`${b}/hwmon`,["hwmon7"]);r.files.set(`${b}/hwmon/hwmon7/temp1_input`,"62000\n");r.files.set(`${b}/hwmon/hwmon7/power1_average`,"78000000\n");r.files.set(`${b}/hwmon/hwmon7/fan1_input`,"1400\n");
    const g=await new CinnaMetrics.GpuProvider(r).sample();assert(g&&g.devices.length===1);const x=g.devices[0];eq(x.vendor,"AMD");near(x.usagePercent!,37);near(x.memoryUsedBytes!,2*1024**3);near(x.coreClockMHz!,2200);near(x.temperatureCelsius!,62);near(x.powerWatts!,78);near(x.fanRpm!,1400);
  });
  test("Intel i915 GPU preserves a real 0 MHz idle clock, exposes requested clock and derives activity", async () => {
    const r=new Reader();r.dirs.set("/sys/class/drm",["card0","card0-HDMI-A-1"]);const b="/sys/class/drm/card0/device",c="/sys/class/drm/card0";
    r.files.set(`${b}/vendor`,"0x8086\n");r.files.set(`${b}/uevent`,"DRIVER=i915\nPCI_SLOT_NAME=0000:00:02.0\n");r.dirs.set(`${b}/hwmon`,[]);
    // ThinkCentre-style i915 output: actual is 0 while idle, requested/current remains non-zero.
    r.files.set(`${c}/gt/gt0/rps_act_freq_mhz`,"0\n");r.files.set(`${c}/gt/gt0/rps_cur_freq_mhz`,"1317\n");
    r.files.set(`${c}/gt_cur_freq_mhz`,"1450\n");r.files.set(`${c}/gt/gt0/rc6_residency_ms`,"1000\n");r.now=10;
    const provider=new CinnaMetrics.GpuProvider(r);const first=await provider.sample();assert(first&&first.devices.length===1);
    eq(first.devices[0].vendor,"Intel");eq(first.devices[0].driver,"i915");near(first.devices[0].coreClockMHz!,0);
    near(first.devices[0].requestedCoreClockMHz!,1317);eq(first.devices[0].usagePercent,null);
    r.files.set(`${c}/gt/gt0/rc6_residency_ms`,"1500\n");r.now=12;const second=await provider.sample();assert(second);near(second.devices[0].usagePercent!,75);
  });
  test("Intel Xe GPU fallback reads tile GT actual frequency and idle residency", async () => {
    const r=new Reader();r.dirs.set("/sys/class/drm",["card0"]);const b="/sys/class/drm/card0/device";
    r.files.set(`${b}/vendor`,"0x8086\n");r.files.set(`${b}/uevent`,"DRIVER=xe\nPCI_SLOT_NAME=0000:00:02.0\n");r.dirs.set(`${b}/hwmon`,[]);
    r.files.set(`${b}/tile0/gt0/freq0/act_freq`,"1200\n");r.files.set(`${b}/tile0/gt0/gtidle/idle_residency_ms`,"500\n");r.now=1;
    const provider=new CinnaMetrics.GpuProvider(r);const first=await provider.sample();assert(first);near(first.devices[0].coreClockMHz!,1200);
    r.files.set(`${b}/tile0/gt0/gtidle/idle_residency_ms`,"800\n");r.now=2;const second=await provider.sample();assert(second);near(second.devices[0].usagePercent!,70);
  });
  test("GPU popup exposes Intel actual/requested clocks without unsupported empty rows", () => {
    const m=menu(); const s: CinnaMetrics.MetricsSnapshot={...snapshot(),gpu:{devices:[{
      id:"intel:0000:00:02.0",card:"card0",vendor:"Intel",driver:"i915",name:"Intel card0",pciAddress:"0000:00:02.0",
      usagePercent:12,memoryUsedBytes:null,memoryTotalBytes:null,coreClockMHz:0,requestedCoreClockMHz:1317,memoryClockMHz:null,
      temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null
    }]}};
    m.receive(s,opts);m.toggle();const rows=(m as any).rows;
    assert(rows.get("gpu:intel:0000:00:02.0:usage").item.actor.visible);
    assert(rows.get("gpu:intel:0000:00:02.0:clock.core").item.actor.visible);
    assert(rows.get("gpu:intel:0000:00:02.0:clock.requested").item.actor.visible);
    eq(rows.has("gpu:intel:0000:00:02.0:temperature"),false);eq(rows.has("gpu:intel:0000:00:02.0:memory.used"),false);m.destroy();
  });
  test("Runtime-suspended AMD dGPU is not probed, keeps its rows and resumes normally", async () => {
    const r=new Reader();r.dirs.set("/sys/class/drm",["card1"]);const b="/sys/class/drm/card1/device";
    r.files.set(`${b}/vendor`,"0x1002\n");r.files.set(`${b}/uevent`,"DRIVER=amdgpu\nPCI_SLOT_NAME=0000:03:00.0\n");
    r.files.set(`${b}/power/runtime_status`,"active\n");r.files.set(`${b}/gpu_busy_percent`,"37\n");
    r.files.set(`${b}/mem_info_vram_used`,String(1024**3));r.files.set(`${b}/mem_info_vram_total`,String(4*1024**3));
    r.dirs.set(`${b}/hwmon`,["hwmon3"]);r.files.set(`${b}/hwmon/hwmon3/temp1_input`,"55000\n");
    const p=new CinnaMetrics.GpuProvider(r);const awake=await p.sample();assert(awake);
    eq(awake.devices[0].runtimeStatus,"active");near(awake.devices[0].usagePercent!,37);
    r.files.set(`${b}/power/runtime_status`,"suspended\n");r.reads=[];r.lists=0;r.now=40;p.requestRescan();
    const asleep=await p.sample();assert(asleep);const x=asleep.devices[0];
    eq(x.runtimeStatus,"suspended");eq(x.usagePercent,null);eq(x.temperatureCelsius,null);eq(x.memoryKind,"vram");
    assert((x.capabilities??[]).includes("usage")&&(x.capabilities??[]).includes("temperature"),"capabilities kept while asleep");
    const touched=r.reads.filter(path=>path.startsWith(b)&&!/\/(?:vendor|uevent|power\/runtime_status)$/.test(path));
    eq(touched.join(","),"","no telemetry reads on a sleeping GPU");eq(r.lists,1,"only /sys/class/drm is listed");
    r.files.set(`${b}/power/runtime_status`,"active\n");r.now=41;const back=await p.sample();assert(back);
    eq(back.devices[0].runtimeStatus,"active");near(back.devices[0].usagePercent!,37);
  });
  test("nvidia-smi is not spawned while the only NVIDIA GPU is runtime-suspended", async () => {
    const r=new Reader();r.dirs.set("/sys/class/drm",["card0","card1"]);
    const i="/sys/class/drm/card0/device",n="/sys/class/drm/card1/device";
    r.files.set(`${i}/vendor`,"0x8086\n");r.files.set(`${i}/uevent`,"DRIVER=i915\nPCI_SLOT_NAME=0000:00:02.0\n");r.files.set(`${i}/power/runtime_status`,"active\n");
    r.files.set(`${n}/vendor`,"0x10de\n");r.files.set(`${n}/uevent`,"DRIVER=nvidia\nPCI_SLOT_NAME=0000:01:00.0\n");r.files.set(`${n}/power/runtime_status`,"suspended\n");
    const spawned:string[]=[];const run=r.runCommand.bind(r);r.runCommand=async argv=>{spawned.push(argv[0]);return run(argv);};
    const g=await new CinnaMetrics.GpuProvider(r).sample();assert(g&&g.devices.length===2);
    eq(spawned.length,0);eq(g.devices[1].runtimeStatus,"suspended");eq(g.devices[0].runtimeStatus,"active");
    r.files.set(`${n}/power/runtime_status`,"active\n");r.now=10;const p=new CinnaMetrics.GpuProvider(r);await p.sample();eq(spawned.join(),"nvidia-smi");
  });
  test("Unknown runtime PM state keeps the previous probing behavior", () => {
    eq(CinnaMetrics.parseRuntimeStatus(null),null);eq(CinnaMetrics.parseRuntimeStatus("unsupported\n"),null);
    eq(CinnaMetrics.parseRuntimeStatus("suspending"),"suspended");eq(CinnaMetrics.parseRuntimeStatus("resuming"),"active");
  });
  test("Sleeping GPU metrics resolve to a suspended status, not N/A or zero, in panel and popup", () => {
    const i18n=new CinnaMetrics.I18n();const dev={id:"amd:0000:03:00.0",card:"card1",vendor:"AMD",driver:"amdgpu",name:"AMD card1",pciAddress:"0000:03:00.0",
      usagePercent:null,memoryUsedBytes:null,memoryTotalBytes:null,memoryKind:"vram" as const,coreClockMHz:null,memoryClockMHz:null,
      temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage","temperature"] as CinnaMetrics.GpuCapability[],runtimeStatus:"suspended" as const};
    const s:CinnaMetrics.MetricsSnapshot={...snapshot(),gpu:{devices:[dev]}};const reg=registryFor(s);
    const usageId=CinnaMetrics.metricIdForGpu(dev.id,"usage"),tempId=CinnaMetrics.metricIdForGpu(dev.id,"temperature");
    const usage=reg.get(usageId)!,temp=reg.get(tempId)!;
    eq(usage.resolve(s,opts).status,"suspended");eq(temp.resolve(s,opts).status,"suspended");
    const row={metric:usageId,enabled:true,label:"",showLabel:true,iconSource:"inherit",format:0,precision:-1} as any;
    eq(CinnaMetrics.formatMetricSample(usage,usage.resolve(s,opts),row,opts,i18n),i18n.text("suspended"));
    eq(CinnaMetrics.formatMetricSample(temp,temp.resolve(s,opts),{...row,metric:tempId},opts,i18n),i18n.text("suspended"));
    const awake={...s,gpu:{devices:[{...dev,runtimeStatus:"active" as const,usagePercent:5}]}};eq(usage.resolve(awake,opts).status,"ok");
    const m=menu();m.receive(s,opts);m.toggle();const rows=(m as any).rows;
    eq(rows.get(`gpu:${dev.id}:runtime`).value.get_text(),i18n.text("suspended"));eq(rows.get(`gpu:${dev.id}:usage`).value.get_text(),i18n.text("suspended"));
    m.receive(awake,opts);eq(rows.get(`gpu:${dev.id}:runtime`).value.get_text(),i18n.text("awake"));eq(rows.get(`gpu:${dev.id}:usage`).value.get_text(),"5%");m.destroy();
  });
  test("GPU actual clock of exactly 0 MHz is shown as Idle in panel and popup", () => {
    const i18n=new CinnaMetrics.I18n();const dev={id:"intel:0000:00:02.0",card:"card0",vendor:"Intel",driver:"i915",name:"Intel card0",pciAddress:"0000:00:02.0",
      usagePercent:3,memoryUsedBytes:null,memoryTotalBytes:null,coreClockMHz:0,requestedCoreClockMHz:300,memoryClockMHz:null,
      temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage","clock.core","clock.requested"] as CinnaMetrics.GpuCapability[]};
    const s:CinnaMetrics.MetricsSnapshot={...snapshot(),gpu:{devices:[dev]}};const reg=registryFor(s);
    const coreId=CinnaMetrics.metricIdForGpu(dev.id,"clock.core"),reqId=CinnaMetrics.metricIdForGpu(dev.id,"clock.requested");
    const core=reg.get(coreId)!,req=reg.get(reqId)!;const row={metric:coreId,format:0,precision:-1} as any;
    eq(CinnaMetrics.formatMetricSample(core,core.resolve(s,opts),row,opts,i18n),i18n.text("idle"));
    assert(/^300(?:\.0+)? MHz$/.test(CinnaMetrics.formatMetricSample(req,req.resolve(s,opts),{...row,metric:reqId},opts,i18n)),"requested clock keeps MHz");
    const busy={...s,gpu:{devices:[{...dev,coreClockMHz:650}]}};
    assert(/^650(?:\.0+)? MHz$/.test(CinnaMetrics.formatMetricSample(core,core.resolve(busy,opts),row,opts,i18n)),"non-zero clock keeps MHz");
    const m=menu();m.receive(s,opts);m.toggle();const rows=(m as any).rows;
    eq(rows.get(`gpu:${dev.id}:clock.core`).value.get_text(),i18n.text("idle"));
    m.receive(busy,opts);eq(rows.get(`gpu:${dev.id}:clock.core`).value.get_text(),"650 MHz");m.destroy();
  });
  test("A single GPU sits directly in its section; several GPUs use the devices list", () => {
    const gpu=(id:string,card:string)=>({id,card,vendor:"Intel",driver:"i915",name:`Intel ${card}`,pciAddress:id.slice(6),usagePercent:5,memoryUsedBytes:null,memoryTotalBytes:null,
      coreClockMHz:300,memoryClockMHz:null,temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage"] as CinnaMetrics.GpuCapability[]});
    const one:CinnaMetrics.MetricsSnapshot={...snapshot(),gpu:{devices:[gpu("intel:0000:00:02.0","card0")]}};
    const two:CinnaMetrics.MetricsSnapshot={...snapshot(),gpu:{devices:[gpu("intel:0000:00:02.0","card0"),gpu("intel:0000:01:00.0","card1")]}};
    const m=menu();const groups=(m as any).groups,rows=(m as any).rows,list=()=>groups.get("gpu-devices");
    m.receive(one,opts);m.toggle();
    eq(list().item.actor.visible,false,"devices list hidden for one GPU");eq(groups.get("gpu:intel:0000:00:02.0").parent,(m as any).gpuSection);
    assert(rows.has("gpu:intel:0000:00:02.0:usage"));m.toggle();
    m.receive(two,opts);m.toggle();
    eq(list().item.actor.visible,true,"devices list shown for two GPUs");
    eq(groups.get("gpu:intel:0000:00:02.0").parent,list().item.menu,"first GPU moved into the list");
    assert(rows.has("gpu:intel:0000:00:02.0:usage")&&rows.has("gpu:intel:0000:01:00.0:usage"));
    eq(rows.get("gpu:intel:0000:00:02.0:usage").parent,groups.get("gpu:intel:0000:00:02.0").item.menu,"rows recreated under the moved group");
    m.toggle();m.receive(one,opts);m.toggle();eq(list().item.actor.visible,false);eq(rows.has("gpu:intel:0000:01:00.0:usage"),false);m.destroy();
  });
  test("Popup reopens the last expanded branch only when remembering is enabled", () => {
    const gpu={id:"intel:0000:00:02.0",card:"card0",vendor:"Intel",driver:"i915",name:"Intel card0",pciAddress:"0000:00:02.0",usagePercent:5,memoryUsedBytes:null,memoryTotalBytes:null,
      coreClockMHz:300,memoryClockMHz:null,temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage"] as CinnaMetrics.GpuCapability[]};
    const s:CinnaMetrics.MetricsSnapshot={...snapshot(),gpu:{devices:[gpu]}};const m=menu();const groups=(m as any).groups;
    m.receive(s,opts);m.toggle();groups.get("gpu:intel:0000:00:02.0").item.menu.open(false);m.toggle();
    m.toggle();eq(groups.get("gpu:intel:0000:00:02.0").item.menu.isOpen,false,"default: opens collapsed");
    groups.get("gpu:intel:0000:00:02.0").item.menu.open(false);m.toggle();
    m.setInteraction({...CinnaMetrics.DEFAULT_POPUP_INTERACTION,rememberGroups:true});
    m.toggle();groups.get("gpu:intel:0000:00:02.0").item.menu.open(false);m.toggle();
    eq(groups.get("gpu:intel:0000:00:02.0").item.menu.isOpen,false,"closed while the popup is hidden");
    m.toggle();eq(groups.get("gpu:intel:0000:00:02.0").item.menu.isOpen,true,"remembered branch reopened");m.destroy();
  });
  test("NVIDIA parser exposes optional nvidia-smi metrics without shell parsing", () => {
    const rows=CinnaMetrics.parseNvidiaSmi("00000000:01:00.0, NVIDIA RTX Test, 42, 1024, 8192, 64, 125.5, 2400, 10500, 35\n");
    eq(rows.length,1);eq(rows[0].pci,"0000:01:00.0");near(rows[0].usage!,42);near(rows[0].memoryUsed!,1024*1024**2);near(rows[0].power!,125.5);near(rows[0].fanPercent!,35);
  });
  test("Diskstats latency is derived from completed I/O time deltas", () => {
    const a=CinnaMetrics.parseDiskStats("8 0 sda 100 0 200 500 50 0 100 300 0 700 0 0\n").get("8:0")!;
    const b=CinnaMetrics.parseDiskStats("8 0 sda 120 0 240 620 60 0 120 360 0 800 0 0\n").get("8:0")!;
    const rate=CinnaMetrics.calculateDiskRate(a,b,10);near(rate.readLatencyMs!,6);near(rate.writeLatencyMs!,6);near(rate.readsPerSecond!,2);near(rate.writesPerSecond!,1);
  });
  test("Mountinfo parser exposes regular persistent filesystems beyond root", () => {
    const mounts=CinnaMetrics.parseMountInfo("36 25 8:3 / / rw - btrfs /dev/sda3 rw\n37 36 8:4 / /home rw - ext4 /dev/sda4 rw\n38 36 0:99 / /run rw - tmpfs tmpfs rw\n");
    eq(mounts.length,3);eq(mounts.filter(CinnaMetrics.displayableMount).map(m=>m.mountPoint).join(","),"/,/home");
  });
  test("Powercap provider derives package watts from RAPL energy deltas and wraparound", async () => {
    const r=new Reader(),root="/sys/class/powercap",base=`${root}/intel-rapl:0`;r.dirs.set(root,["intel-rapl:0"]);r.dirs.set(base,[]);
    r.files.set(`${base}/name`,"package-0\n");r.files.set(`${base}/enabled`,"1\n");r.files.set(`${base}/max_energy_range_uj`,"100000000\n");
    r.files.set(`${base}/energy_uj`,"95000000\n");r.now=1;const p=new CinnaMetrics.PowercapProvider(r);const a=await p.sample();assert(a);eq(a.packagePowerWatts,null);
    r.files.set(`${base}/energy_uj`,"5000000\n");r.now=2;const b=await p.sample();assert(b);near(b.packagePowerWatts!,10);near(b.domains[0].energyJoules!,5);
  });
  test("Powercap treats a long suspend-like sample gap as a new baseline", async () => {
    const r=new Reader(),root="/sys/class/powercap",base=`${root}/intel-rapl:0`;r.dirs.set(root,["intel-rapl:0"]);r.dirs.set(base,[]);
    r.files.set(`${base}/name`,"package-0\n");r.files.set(`${base}/energy_uj`,"10000000\n");r.files.set(`${base}/max_energy_range_uj`,"100000000\n");
    r.now=1;const p=new CinnaMetrics.PowercapProvider(r);await p.sample();r.files.set(`${base}/energy_uj`,"80000000\n");r.now=120;
    const after=await p.sample();assert(after);eq(after.packagePowerWatts,null);
  });
  test("Powercap discovery supports nested intel-rapl class layout", async () => {
    const r=new Reader(),root="/sys/class/powercap",family=`${root}/intel-rapl`,base=`${family}/intel-rapl:0`;
    r.dirs.set(root,["intel-rapl"]);r.dirs.set(family,["intel-rapl:0"]);r.dirs.set(base,[]);r.files.set(`${base}/name`,"package-0\n");r.files.set(`${base}/energy_uj`,"1000000\n");
    const p=await new CinnaMetrics.PowercapProvider(r).sample();assert(p&&p.domains.length===1);eq(p.domains[0].name,"package-0");
  });
  test("Powercap sums multiple CPU packages and treats an implausible decrease as reset", async () => {
    const r=new Reader(),root="/sys/class/powercap",a=`${root}/pkg0`,b=`${root}/pkg1`;r.dirs.set(root,["pkg0","pkg1"]);r.dirs.set(a,[]);r.dirs.set(b,[]);
    for(const [base,name,energy] of [[a,"package-0","50000000"],[b,"package-1","20000000"]] as const){r.files.set(`${base}/name`,`${name}\n`);r.files.set(`${base}/energy_uj`,`${energy}\n`);r.files.set(`${base}/max_energy_range_uj`,"100000000\n");}
    r.now=1;const p=new CinnaMetrics.PowercapProvider(r);await p.sample();
    r.files.set(`${a}/energy_uj`,"10000000\n");r.files.set(`${b}/energy_uj`,"40000000\n");r.now=2;const reset=await p.sample();assert(reset);eq(reset.domains.find(d=>d.name==="package-0")!.powerWatts,null);near(reset.domains.find(d=>d.name==="package-1")!.powerWatts!,20);near(reset.packagePowerWatts!,20);
    r.files.set(`${a}/energy_uj`,"20000000\n");r.files.set(`${b}/energy_uj`,"50000000\n");r.now=3;const next=await p.sample();assert(next);near(next.packagePowerWatts!,20);
  });

  test("Metric registry publishes CPU frequency, GPU, battery, network radio and extended hwmon", () => {
    const reg=new CinnaMetrics.MetricRegistry();const s:any=snapshot();
    s.cpu={...s.cpu,frequencyAverageMHz:3000,load1:1,load5:.5,load15:.25,uptimeSeconds:3600,cores:[{...s.cpu.cores[0],frequencyMHz:3200}]};
    s.network={...s.network,interfaces:[{...s.network.interfaces[0],speedMbps:1000,speedCapable:true,wireless:true,wirelessSignalDbm:-45,wirelessQualityPercent:85}]};
    s.gpu={devices:[{id:"amd:0000:03:00.0",card:"card0",vendor:"AMD",driver:"amdgpu",name:"AMD card0",pciAddress:"0000:03:00.0",usagePercent:50,memoryUsedBytes:1,memoryTotalBytes:2,coreClockMHz:2000,memoryClockMHz:1000,temperatureCelsius:60,powerWatts:70,fanRpm:1000,fanPercent:null}]};
    s.battery={batteries:[{id:"BAT0",name:"BAT0",manufacturer:null,model:null,status:"Discharging",capacityPercent:80,energyNowWh:40,energyFullWh:50,energyFullDesignWh:55,powerWatts:10,voltageVolts:12,currentAmps:.8,cycleCount:100,healthPercent:90,timeToEmptySeconds:14400,timeToFullSeconds:null}]};
    s.powercap={packagePowerWatts:35,domains:[{id:"intel-rapl:0:package-0",name:"package-0",energyJoules:1234,powerWatts:35}]};
    const ps=sensor("p","amdgpu","Power 1") as any;ps.kind="power";ps.unit="watts";s.hardware={sensors:[reading(75,"ok",ps)]};
    reg.update(s,opts,new CinnaMetrics.I18n());
    for(const id of ["cpu.frequency.average","cpu.power.package","cpu.load.1","system.uptime","network.selected.speed","network.selected.signal",CinnaMetrics.metricIdForGpu("amd:0000:03:00.0","usage"),CinnaMetrics.metricIdForBattery("BAT0","capacity"),CinnaMetrics.metricIdForPowerDomain("intel-rapl:0:package-0","power"),CinnaMetrics.metricIdForSensor("p")])assert(reg.has(id),id);
  });

  test("Metric catalog omits unsupported Ethernet, partial battery and iGPU capabilities", () => {
    const reg=new CinnaMetrics.MetricRegistry(),s:any=snapshot();
    s.network={...s.network,selected:["eno1"],interfaces:[{...s.network.interfaces[0],name:"eno1",speedCapable:false,wireless:false}]};
    s.gpu={devices:[{id:"intel:0000:00:02.0",card:"card0",vendor:"Intel",driver:"i915",name:"Intel card0",pciAddress:"0000:00:02.0",usagePercent:12,memoryUsedBytes:null,memoryTotalBytes:null,memoryUsagePercent:null,memoryKind:null,sharedMemoryUsedBytes:null,sharedMemoryTotalBytes:null,coreClockMHz:800,requestedCoreClockMHz:null,memoryClockMHz:null,temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage","clock.core"]}]};
    s.battery={batteries:[{id:"BAT0",name:"BAT0",manufacturer:null,model:null,status:"Discharging",capacityPercent:80,energyNowWh:null,energyFullWh:null,energyFullDesignWh:null,powerWatts:null,voltageVolts:null,currentAmps:null,cycleCount:null,healthPercent:null,timeToEmptySeconds:null,timeToFullSeconds:null,capabilities:["capacity","status"]}]};
    reg.update(s,opts,new CinnaMetrics.I18n());
    assert(!reg.has("network.selected.speed"));assert(!reg.has("network.selected.signal"));assert(!reg.has(CinnaMetrics.metricIdForNetworkInterface("eno1","signal")));
    assert(reg.has(CinnaMetrics.metricIdForGpu("intel:0000:00:02.0","usage")));assert(!reg.has(CinnaMetrics.metricIdForGpu("intel:0000:00:02.0","temperature")));
    assert(reg.has(CinnaMetrics.metricIdForBattery("BAT0","capacity")));assert(!reg.has(CinnaMetrics.metricIdForBattery("BAT0","cycles")));assert(!reg.has("cpu.power.package"));
  });

  test("Selected-network signal stays registered (unavailable) when the route leaves Wi-Fi", () => {
    const reg=new CinnaMetrics.MetricRegistry(),s:any=snapshot();
    const eth={...iface("eno1",true),index:"2",speedCapable:true,speedMbps:1000,wireless:false};
    const wifi={...iface("wlp2s0",true),index:"3",speedCapable:false,speedMbps:null,wireless:true,wirelessSignalDbm:-48,wirelessQualityPercent:70,wirelessQualityEstimated:true};
    const status=(id:string)=>reg.get(id)!.resolve(s,opts);
    s.network=CinnaMetrics.aggregateNetwork([eth,wifi],["wlp2s0"]);reg.update(s,opts,new CinnaMetrics.I18n());
    eq(status("network.selected.signal").value,-48);eq(status("network.selected.speed").status,"unavailable","Wi-Fi has no sysfs link speed");
    s.network=CinnaMetrics.aggregateNetwork([eth,wifi],["eno1"]);reg.update(s,opts,new CinnaMetrics.I18n());
    assert(reg.has("network.selected.signal"),"a pinned Wi-Fi signal keeps its definition (icon) on Ethernet");
    eq(status("network.selected.signal").status,"unavailable");eq(status("network.selected.speed").value,1000);
    s.network=CinnaMetrics.aggregateNetwork([eth,wifi],[]);reg.update(s,opts,new CinnaMetrics.I18n());
    eq(status("network.selected.signal").status,"unavailable","Wi-Fi off: no selected interface");
    s.network=CinnaMetrics.aggregateNetwork([eth,wifi],["eno1","wlp2s0"]);reg.update(s,opts,new CinnaMetrics.I18n());
    eq(status("network.selected.signal").status,"unavailable");eq(status("network.selected.speed").status,"unavailable");
  });

  test("Derived Intel RC6 usage is labeled as non-idle activity rather than engine utilization", () => {
    const old=MockNative.gettextLocale;MockNative.gettextLocale="en";const reg=new CinnaMetrics.MetricRegistry(),s:any=snapshot();
    s.gpu={devices:[{id:"intel:0000:00:02.0",card:"card0",vendor:"Intel",driver:"i915",name:"Intel card0",pciAddress:"0000:00:02.0",usagePercent:35,memoryUsedBytes:null,memoryTotalBytes:null,coreClockMHz:800,memoryClockMHz:null,temperatureCelsius:null,powerWatts:null,fanRpm:null,fanPercent:null,capabilities:["usage","clock.core"],telemetry:{usage:{source:"i915:rc6-residency",quality:"derived"}}}]};
    reg.update(s,opts,new CinnaMetrics.I18n());const def=reg.get(CinnaMetrics.metricIdForGpu("intel:0000:00:02.0","usage"));assert(def);assert(def.label.includes("Activity (non-idle)"));MockNative.gettextLocale=old;
  });

  test("Hardware discovery validates numeric candidates and records source quality", async () => {
    const r=new Reader();
    r.files.set("/bad","12 MHz\n");r.files.set("/fallback","2200\n");r.files.set("/direct","3600\n");
    const value=await CinnaMetrics.readFirstTelemetryNumber(r,[
      {path:"/bad",source:"bad",quality:"direct"},
      {path:"/fallback",source:"fallback",quality:"fallback",min:1,max:5000},
      {path:"/direct",source:"direct",quality:"direct"}
    ]);
    assert(value);eq(value.value,2200);eq(value.provenance.source,"fallback");eq(value.provenance.quality,"fallback");
    eq(CinnaMetrics.finiteTelemetryNumber("NaN"),null);eq(CinnaMetrics.finiteTelemetryNumber("0x10"),null);
    eq(CinnaMetrics.normalizePciAddress("00000000:03:00.0"),"0000:03:00.0");
    eq(CinnaMetrics.normalizePciAddress("03:00.0"),"0000:03:00.0");
    eq(CinnaMetrics.normalizePciAddress("0001:03:00.0"),"0001:03:00.0");
    assert(CinnaMetrics.stableHardwareId("gpu","Intel","0000:03:00.0","i915","card0") !== CinnaMetrics.stableHardwareId("gpu","Intel","0001:03:00.0","i915","card0"));
  });
  test("CPU frequency discovery prefers hardware current frequency over requested and proc fallbacks", async () => {
    const r=new Reader();r.files.set("/proc/stat",cpuA);r.files.set("/proc/cpuinfo","processor : 0\ncpu MHz : 1800\nprocessor : 1\ncpu MHz : 1700\n");
    r.files.set("/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_cur_freq","3600000\n");
    r.files.set("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq","2200000\n");
    r.files.set("/sys/devices/system/cpu/cpu1/cpufreq/scaling_cur_freq","2200000\n");
    const cpu=await new CinnaMetrics.CpuProvider(r).sample();assert(cpu);
    near(cpu.cores[0].frequencyMHz!,3600);eq(cpu.cores[0].frequencySource!.source,"cpufreq:cpuinfo_cur_freq");eq(cpu.cores[0].frequencySource!.quality,"direct");
    near(cpu.cores[1].frequencyMHz!,2200);eq(cpu.cores[1].frequencySource!.source,"cpufreq:scaling_cur_freq");eq(cpu.cores[1].frequencySource!.quality,"fallback");
    near(cpu.frequencyAverageMHz!,2900);
    r.reads=[];await new CinnaMetrics.CpuProvider(r).sample(); // independent provider must rediscover
    const cachedProvider=new CinnaMetrics.CpuProvider(r);await cachedProvider.sample();r.reads=[];await cachedProvider.sample();
    assert(r.reads.includes("/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_cur_freq"));
    assert(!r.reads.includes("/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_avg_freq"));
    assert(!r.reads.includes("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq"));
    assert(r.reads.includes("/sys/devices/system/cpu/cpu1/cpufreq/scaling_cur_freq"));
    assert(!r.reads.includes("/sys/devices/system/cpu/cpu1/cpufreq/cpuinfo_cur_freq"));
  });
  test("hwmon discovery merges physical device attributes and supports humidity and averaged power", async () => {
    const r=new Reader(),root="/sys/class/hwmon",base=`${root}/hwmon0`,dev=`${base}/device`;
    r.dirs.set(root,["hwmon0"]);r.dirs.set(base,["name"]);r.dirs.set(dev,["power1_average","power1_label","humidity1_input","humidity1_label"]);
    r.files.set(`${base}/name`,"boardmon\n");r.links.set(dev,"/sys/devices/platform/boardmon.0");
    r.files.set(`${dev}/power1_average`,"12500000\n");r.files.set(`${dev}/power1_label`,"Package Power\n");
    r.files.set(`${dev}/humidity1_input`,"45500\n");r.files.set(`${dev}/humidity1_label`,"Ambient\n");
    const hw=await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample();
    const power=hw.sensors.find(item=>item.sensor.kind==="power")!,humidity=hw.sensors.find(item=>item.sensor.kind==="humidity")!;
    near(power.value!,12.5);eq(power.sensor.sourceItem,"average");eq(power.sensor.label,"Package Power");
    near(humidity.value!,45.5);eq(humidity.sensor.unit,"percent");eq(humidity.sensor.label,"Ambient");
  });
  test("hwmon class attributes take precedence over duplicate physical-device attributes", async () => {
    const r=new Reader(),root="/sys/class/hwmon",base=`${root}/hwmon0`,dev=`${base}/device`;
    r.dirs.set(root,["hwmon0"]);r.dirs.set(base,["name","temp1_input"]);r.dirs.set(dev,["temp1_input"]);
    r.files.set(`${base}/name`,"dualview\n");r.files.set(`${base}/temp1_input`,"42000\n");r.files.set(`${dev}/temp1_input`,"99000\n");
    const hw=await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample();near(hw.sensors[0].value!,42);eq(hw.sensors[0].sensor.sourcePath,`${base}/temp1_input`);
  });
  test("hwmon power cap alarm is surfaced without discarding the power reading", async () => {
    const r=new Reader(),root="/sys/class/hwmon",base=`${root}/hwmon0`;r.dirs.set(root,["hwmon0"]);
    r.dirs.set(base,["name","power1_input","power1_cap_alarm"]);r.files.set(`${base}/name`,"boardpower\n");
    r.files.set(`${base}/power1_input`,"65000000\n");r.files.set(`${base}/power1_cap_alarm`,"1\n");r.links.set(base,"/sys/devices/platform/boardpower/hwmon/hwmon0");
    const hw=await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample();const power=hw.sensors.find(x=>x.sensor.kind==="power")!;
    near(power.value!,65);eq(power.alarm,true);assert(power.sensor.alarmPaths.some(path=>path.endsWith("power1_cap_alarm")));
  });
  test("Storage resolves a synthetic mount through sysfs block topology and keeps device-mapper display name", async () => {
    const r=new Reader();r.now=1;
    r.files.set("/proc/diskstats","253 0 dm-0 100 0 2000 10 50 0 1000 20 0 500 600\n8 0 sda 200 0 5000 20 100 0 3000 30 0 900 1000\n");
    r.files.set("/proc/self/mountinfo","36 25 0:42 / / rw - ext4 /dev/mapper/vg-root rw\n");r.filesystems.set("/",{totalBytes:1000,freeBytes:400});
    r.links.set("/sys/dev/block/0:42","/sys/devices/virtual/block/dm-0");r.links.set("/sys/class/block/dm-0","/sys/devices/virtual/block/dm-0");
    r.files.set("/sys/class/block/dm-0/dm/name","vg-root\n");r.links.set("/dev/mapper/vg-root","/dev/dm-0");
    const storage=await new CinnaMetrics.StorageProvider(r).sample();assert(storage&&storage.root);eq(storage.root.deviceName,"dm-0");eq(storage.root.displayName,"vg-root");
  });
  test("Storage metric identity survives sda/sdb renaming through /dev/disk/by-id", async () => {
    async function sample(name:string){
      const r=new Reader();r.now=1;r.dirs.set("/dev/disk/by-id",["wwn-cinnametrics-test"]);r.links.set("/dev/disk/by-id/wwn-cinnametrics-test",`/dev/${name}`);
      const link=`/sys/devices/pci0000:00/0000:00:17.0/ata1/host0/target0:0:0/0:0:0:0/block/${name}`;
      r.links.set(`/sys/class/block/${name}`,link);r.links.set("/sys/dev/block/8:0",link);
      r.files.set("/proc/diskstats",`8 0 ${name} 100 0 2000 10 50 0 1000 20 0 500 600\n`);
      r.files.set("/proc/self/mountinfo",`36 25 8:0 / / rw - ext4 /dev/${name} rw\n`);r.filesystems.set("/",{totalBytes:1000,freeBytes:400});
      return await new CinnaMetrics.StorageProvider(r).sample();
    }
    const a=await sample("sda"),b=await sample("sdb");assert(a&&b);eq(a.devices[0].stableId,"by-id:wwn-cinnametrics-test");eq(b.devices[0].stableId,a.devices[0].stableId);
    const reg=new CinnaMetrics.MetricRegistry(),s:any=snapshot();s.storage=a;reg.update(s,opts,new CinnaMetrics.I18n());
    const old=CinnaMetrics.metricIdForStorageDevice("sda","read.rate"),current=CinnaMetrics.metricIdForStorageDevice(a.devices[0].stableId,"read.rate");
    eq(reg.migrationTarget(old),current);assert(reg.has(current));
  });
  test("Storage hotplug diskseq invalidates stale by-id aliases and diskstats baseline on name reuse", async () => {
    const r=new Reader();r.now=1;r.filesystems.set("/",{totalBytes:1000,freeBytes:400});r.files.set("/proc/self/mountinfo","36 25 8:16 / / rw - ext4 /dev/sdb rw\n");
    const link="/sys/devices/pci0000:00/usb1/1-2/host8/target8:0:0/8:0:0:0/block/sdb";r.links.set("/sys/class/block/sdb",link);r.links.set("/sys/dev/block/8:16",link);
    r.dirs.set("/dev/disk/by-id",["usb-OLD"]);r.links.set("/dev/disk/by-id/usb-OLD","/dev/sdb");r.files.set("/sys/class/block/sdb/diskseq","101\n");
    r.files.set("/proc/diskstats","8 16 sdb 100 0 2000 10 50 0 1000 20 0 500 600\n");
    const p=new CinnaMetrics.StorageProvider(r),old=await p.sample();assert(old);eq(old.devices[0].stableId,"by-id:usb-OLD");
    r.now=2;r.dirs.set("/dev/disk/by-id",["usb-NEW"]);r.links.delete("/dev/disk/by-id/usb-OLD");r.links.set("/dev/disk/by-id/usb-NEW","/dev/sdb");
    r.files.set("/sys/class/block/sdb/diskseq","102\n");r.files.set("/proc/diskstats","8 16 sdb 500 0 9000 50 400 0 7000 60 0 900 1100\n");
    const fresh=await p.sample();assert(fresh);eq(fresh.devices[0].stableId,"by-id:usb-NEW");eq(fresh.devices[0].readBytesPerSecond,null);eq(fresh.devices[0].writesPerSecond,null);
  });

  test("Battery discovery excludes absent packs, respects direct time estimates and converts charge units with voltage", async () => {
    const r=new Reader(),root="/sys/class/power_supply",a=`${root}/BAT0`,b=`${root}/BAT1`;r.dirs.set(root,["BAT0","BAT1"]);
    r.files.set(`${a}/type`,"Battery\n");r.files.set(`${a}/present`,"0\n");
    r.files.set(`${b}/type`,"Battery\n");r.files.set(`${b}/present`,"1\n");r.files.set(`${b}/status`,"Discharging\n");
    r.files.set(`${b}/charge_now`,"3000000\n");r.files.set(`${b}/charge_full`,"5000000\n");r.files.set(`${b}/charge_full_design`,"6000000\n");
    r.files.set(`${b}/voltage_now`,"12000000\n");r.files.set(`${b}/current_now`,"1000000\n");r.files.set(`${b}/time_to_empty_now`,"7200\n");
    const result=await new CinnaMetrics.BatteryProvider(r).sample();assert(result);eq(result.batteries.length,1);const x=result.batteries[0];eq(x.id,"BAT1");
    near(x.energyNowWh!,36);near(x.energyFullWh!,60);near(x.capacityPercent!,60);near(x.powerWatts!,12);near(x.healthPercent!,500/600*100);eq(x.timeToEmptySeconds,7200);
  });
  test("Battery charge-only full/design energy uses nominal design voltage when firmware provides it", async () => {
    const r=new Reader(),base="/sys/class/power_supply/BAT0";r.dirs.set("/sys/class/power_supply",["BAT0"]);r.files.set(`${base}/type`,"Battery\n");
    r.files.set(`${base}/status`,"Discharging\n");r.files.set(`${base}/charge_now`,"3000000\n");r.files.set(`${base}/charge_full`,"5000000\n");
    r.files.set(`${base}/charge_full_design`,"6000000\n");r.files.set(`${base}/voltage_now`,"12000000\n");r.files.set(`${base}/voltage_min_design`,"11100000\n");
    const result=await new CinnaMetrics.BatteryProvider(r).sample();assert(result);const b=result.batteries[0];
    near(b.energyNowWh!,33.3);near(b.energyFullWh!,55.5);near(b.energyFullDesignWh!,66.6);near(b.healthPercent!,500/600*100);
    near(b.capacityPercent!,60); // charge ratio must not drift with instantaneous voltage
    assert(b.capabilities?.includes("energy.full"));assert(b.capabilities?.includes("energy.design"));
  });
  test("Charge-based batteries near full keep energy below the total and a real time to full", async () => {
    const r=new Reader(),base="/sys/class/power_supply/BAT0";r.dirs.set("/sys/class/power_supply",["BAT0"]);
    // Dell Latitude 3440 values: the terminal voltage is well above nominal while charging.
    for(const [key,value] of Object.entries({type:"Battery",status:"Charging",capacity:"90",charge_now:"3300000",charge_full:"3669000",charge_full_design:"4737000",
      voltage_now:"12900000",voltage_min_design:"11400000",current_now:"1000000"}))r.files.set(`${base}/${key}`,`${value}\n`);
    const charging=(await new CinnaMetrics.BatteryProvider(r).sample())!.batteries[0];
    near(charging.energyNowWh!,37.62);near(charging.energyFullWh!,41.8266);near(charging.powerWatts!,12.9);near(charging.timeToFullSeconds!,0.369*3600);
    r.files.set(`${base}/status`,"Discharging\n");r.files.set(`${base}/voltage_now`,"10800000\n");
    const draining=(await new CinnaMetrics.BatteryProvider(r).sample())!.batteries[0];near(draining.timeToEmptySeconds!,3.3*3600);near(draining.energyNowWh!,37.62);
  });
  test("Invalid battery capacity and negative energy do not become healthy readings", async () => {
    const r=new Reader(),base="/sys/class/power_supply/BAT0";r.dirs.set("/sys/class/power_supply",["BAT0"]);
    r.files.set(`${base}/type`,"Battery\n");r.files.set(`${base}/capacity`,"999\n");r.files.set(`${base}/energy_now`,"-1\n");
    const p=new CinnaMetrics.BatteryProvider(r),first=await p.sample();assert(first);const b=first.batteries[0];
    eq(b.capacityPercent,null);eq(b.energyNowWh,null);assert(!b.capabilities?.includes("capacity"));assert(!b.capabilities?.includes("energy.now"));
    r.files.set(`${base}/charge_now`,"3000000\n");r.files.set(`${base}/charge_full`,"5000000\n");
    const recovered=await p.sample();assert(recovered);near(recovered.batteries[0].capacityPercent!,60);
    r.files.set(`${base}/present`,"0\n");eq(await p.sample(),null);
    r.files.set(`${base}/present`,"1\n");r.files.delete(`${base}/charge_now`);r.files.delete(`${base}/charge_full`);
    const replaced=await p.sample();assert(replaced);assert(!replaced.batteries[0].capabilities?.includes("capacity"));
  });
  test("AMD GPU discovery falls back to GTT, exposes memory activity and preserves provenance", async () => {
    const r=new Reader(),root="/sys/class/drm",b=`${root}/card0/device`;r.dirs.set(root,["card0"]);
    r.files.set(`${b}/vendor`,"0x1002\n");r.files.set(`${b}/uevent`,"DRIVER=amdgpu\nPCI_SLOT_NAME=0000:05:00.0\n");r.dirs.set(`${b}/hwmon`,[]);
    r.files.set(`${b}/gpu_busy_percent`,"41\n");r.files.set(`${b}/mem_busy_percent`,"23\n");r.files.set(`${b}/mem_info_gtt_used`,String(3*1024**3));r.files.set(`${b}/mem_info_gtt_total`,String(8*1024**3));
    const g=await new CinnaMetrics.GpuProvider(r).sample();assert(g);const x=g.devices[0];eq(x.memoryKind,"gtt");near(x.memoryUsedBytes!,3*1024**3);near(x.memoryTotalBytes!,8*1024**3);near(x.memoryUsagePercent!,23);
    eq(x.telemetry!.usage.quality,"direct");eq(x.telemetry!.memory.source,`${b}/mem_info_gtt_*`);
  });
  test("Intel multi-GT discovery summarizes clocks and averages activity across available GTs", async () => {
    const r=new Reader(),root="/sys/class/drm",card=`${root}/card0`,b=`${card}/device`;r.dirs.set(root,["card0"]);r.dirs.set(`${card}/gt`,["gt0","gt1"]);
    r.files.set(`${b}/vendor`,"0x8086\n");r.files.set(`${b}/uevent`,"DRIVER=i915\nPCI_SLOT_NAME=0000:00:02.0\n");r.dirs.set(`${b}/hwmon`,[]);
    r.files.set(`${card}/gt/gt0/rps_act_freq_mhz`,"300\n");r.files.set(`${card}/gt/gt1/rps_act_freq_mhz`,"900\n");
    r.files.set(`${card}/gt/gt0/rc6_residency_ms`,"1000\n");r.files.set(`${card}/gt/gt1/rc6_residency_ms`,"2000\n");r.now=10;
    const p=new CinnaMetrics.GpuProvider(r);const first=await p.sample();assert(first);near(first.devices[0].coreClockMHz!,900);
    r.files.set(`${card}/gt/gt0/rc6_residency_ms`,"1500\n");r.files.set(`${card}/gt/gt1/rc6_residency_ms`,"2250\n");r.now=11;
    const second=await p.sample();assert(second);near(second.devices[0].usagePercent!,62.5);eq(second.devices[0].telemetry!.usage.quality,"derived");
  });
  test("Generic powercap discovery accepts non-RAPL domains that expose energy_uj", async () => {
    const r=new Reader(),root="/sys/class/powercap",base=`${root}/vendor-zone0`;r.dirs.set(root,["vendor-zone0"]);r.dirs.set(base,[]);
    r.files.set(`${base}/name`,"soc-package\n");r.files.set(`${base}/energy_uj`,"1000000\n");r.now=1;
    const p=new CinnaMetrics.PowercapProvider(r);const first=await p.sample();assert(first&&first.domains.length===1);eq(first.domains[0].name,"soc-package");
    r.files.set(`${base}/energy_uj`,"3000000\n");r.now=2;const second=await p.sample();assert(second);near(second.domains[0].powerWatts!,2);
  });
  test("Humidity hwmon ABI is normalized from milli-percent and rejects impossible values", () => {
    near(CinnaMetrics.parseHwmonValue("humidity","48500")!,48.5);eq(CinnaMetrics.parseHwmonValue("humidity","101000"),null);
    eq(CinnaMetrics.sensorMeasurementFromName("humidity2_input")!.kind,"humidity");eq(CinnaMetrics.sensorUnitForKind("humidity"),"percent");
  });
  test("Humidity sensor formatter uses percent, never frequency units", () => {
    const h={...sensor("humidity","boardmon","Ambient"),kind:"humidity",unit:"percent"} as CinnaMetrics.SensorDefinition;
    eq(CinnaMetrics.formatSensorValue(reading(45.5,"ok",h),new CinnaMetrics.I18n(),opts),"46%");
  });
  test("NetworkProvider ignores negative sentinel speed values on virtual interfaces", async () => {
    const r=new Reader(); r.dirs.set("/sys/class/net",["enp6s0"]); r.dirs.set("/sys/class/ieee80211",[]);
    r.files.set("/sys/class/net/enp6s0/operstate","up\n"); r.files.set("/sys/class/net/enp6s0/carrier","1\n");
    r.files.set("/sys/class/net/enp6s0/ifindex","2\n"); r.files.set("/sys/class/net/enp6s0/type","1\n");
    r.files.set("/sys/class/net/enp6s0/speed","-1\n");
    r.files.set("/proc/net/dev","Inter-|   Receive\n face |bytes    packets\n enp6s0: 1000 10 0 0 0 0 0 0 500 5 0 0 0 0 0 0\n");
    const n=await new CinnaMetrics.NetworkProvider(r).sample(); assert(n);
    const net=n.interfaces.find(item=>item.name==="enp6s0"); assert(net);
    eq(net.speedMbps,null); eq(net.speedCapable,false);
  });
  test("AMD APU GTT fallback does not duplicate shared memory capabilities and prunes Intel idle cache on unplug", async () => {
    const r=new Reader(),root="/sys/class/drm",b=`${root}/card0/device`; r.dirs.set(root,["card0"]);
    r.files.set(`${b}/vendor`,"0x1002\n"); r.files.set(`${b}/uevent`,"DRIVER=amdgpu\nPCI_SLOT_NAME=0000:05:00.0\n"); r.dirs.set(`${b}/hwmon`,[]);
    r.files.set(`${b}/mem_info_gtt_used`,String(2*1024**3)); r.files.set(`${b}/mem_info_gtt_total`,String(4*1024**3));
    const gpu=new CinnaMetrics.GpuProvider(r);
    const g=await gpu.sample(); assert(g); const x=g.devices[0];
    const caps=x.capabilities ?? [];
    eq(x.memoryKind,"gtt"); eq(x.sharedMemoryUsedBytes,null); eq(x.sharedMemoryTotalBytes,null);
    assert(!caps.includes("memory.shared.used")); assert(!caps.includes("memory.shared.total"));

    const r2=new Reader(),card=`${root}/card1`,b2=`${card}/device`; r2.dirs.set(root,["card1"]); r2.dirs.set(`${card}/gt`,["gt0"]);
    r2.files.set(`${b2}/vendor`,"0x8086\n"); r2.files.set(`${b2}/uevent`,"DRIVER=i915\nPCI_SLOT_NAME=0000:00:02.0\n"); r2.dirs.set(`${b2}/hwmon`,[]);
    r2.files.set(`${card}/gt/gt0/rc6_residency_ms`,"1000\n"); r2.now=10;
    const intel=new CinnaMetrics.GpuProvider(r2);
    await intel.sample();
    r2.dirs.set(root,[]); r2.now=50;
    eq(await intel.sample(),null);
    r2.dirs.set(root,["card1"]); r2.files.set(`${card}/gt/gt0/rc6_residency_ms`,"1500\n"); r2.now=90;
    const replug=await intel.sample(); assert(replug); eq(replug.devices[0].usagePercent,null);
  });
  test("BatteryProvider omits capabilities when sysfs files contain invalid or negative sentinel values", async () => {
    const r=new Reader(),base="/sys/class/power_supply/BAT0"; r.dirs.set("/sys/class/power_supply",["BAT0"]);
    r.files.set(`${base}/type`,"Battery\n"); r.files.set(`${base}/status`,"Unknown\n");
    r.files.set(`${base}/cycle_count`,"-1\n"); r.files.set(`${base}/power_now`,"bad\n"); r.files.set(`${base}/current_now`,"bad\n");
    const b=await new CinnaMetrics.BatteryProvider(r).sample(); assert(b&&b.batteries.length===1);
    const caps=b.batteries[0].capabilities ?? [];
    assert(!caps.includes("cycles")); assert(!caps.includes("power")); assert(!caps.includes("current"));
  });
  test("Formatter avoids negative zero in percentages and temperatures", () => {
    eq(CinnaMetrics.formatPercentPrecision(-0.2,0),"0%");
    eq(CinnaMetrics.formatPercentPrecision(-0.02,1),"0.0%");
    eq(CinnaMetrics.formatTemperature(-0.2,"celsius",0),"0 \u00b0C");
    eq(CinnaMetrics.formatTemperature(-0.02,"celsius",1),"0.0 \u00b0C");
    eq(CinnaMetrics.formatTemperature(-17.78,"fahrenheit",0),"0 \u00b0F");
  });
  test("SamplingLoop ignores stale resolution and allows immediate restart after stop during in-flight read", async () => {
    const host=new Host(); const resolvers: Array<(v:number)=>void>=[]; const seen:number[]=[];
    const loop=new CinnaMetrics.SamplingLoop(host,()=>new Promise<number>(r=>{resolvers.push(r);}),v=>{seen.push(v);},error=>{throw error;});
    loop.start(5); eq(resolvers.length,1);
    loop.stop();
    loop.start(5); eq(resolvers.length,2);
    resolvers[0](111); await flush(); eq(seen.length,0);
    resolvers[1](222); await flush(); eq(seen.length,1); eq(seen[0],222);
    loop.stop();
  });
  test("MetricsMenu formats storage device IOPS precision consistently with root volume", () => {
    const m=menu();
    const s:CinnaMetrics.MetricsSnapshot={...snapshot(),storage:{...storageFixture(),devices:[{
      name:"nvme0n1",major:259,minor:0,stableId:"nvme0n1",readBytesTotal:0,writeBytesTotal:0,readBytesPerSecond:0,writeBytesPerSecond:0,
      readsPerSecond:12.4,writesPerSecond:2.3,utilizationPercent:null,readLatencyMs:null,writeLatencyMs:null
    }]}};
    m.receive(s,opts); m.toggle();
    const rows=(m as any).rows as Map<string,{value:{get_text():string}}>;
    eq(rows.get("disk:nvme0n1:read.iops")!.value.get_text(),"12 IOPS");
    eq(rows.get("disk:nvme0n1:write.iops")!.value.get_text(),"2.3 IOPS");
  });
  test("MetricsMenu toggles cinnametrics-no-icons class and assigns storage icons to storage details", () => {
    const service=iconService(), m=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service);
    m.setAppearance({...appearance,popupIcons:false});
    assert((m as any).menu.actor.styleClasses.has("cinnametrics-no-icons"));
    m.setAppearance(appearance);
    assert(!(m as any).menu.actor.styleClasses.has("cinnametrics-no-icons"));
    const rows=(m as any).rows as Map<string,{icon:any}>;
    const iconKinds=(m as any).iconActors as Map<any,string>;
    eq(iconKinds.get(rows.get("storage-device")!.icon),"storage");
    eq(iconKinds.get(rows.get("storage-filesystem")!.icon),"storage");
    m.destroy(); service.dispose();
  });

  // Audit 2026-12-21: both failed before the corresponding fix.
  test("Choices that Cinnamon resets on a schema upgrade are restored, but a deliberate default is respected", async () => {
    const make=(id:number):any=>new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,id);
    const a=make(401);await flush();
    a.settings.externalChange("temperature-sensor","hwmon:board:temp3");a.settings.externalChange("network-interface","iface:br0");
    a.settings.externalChange("refresh-interval",10);
    const saved=a.settings.getValue("saved-choices");a.on_applet_removed_from_panel();await flush();
    eq(JSON.stringify(saved),JSON.stringify({"refresh-interval":10,"temperature-sensor":"hwmon:board:temp3","network-interface":"iface:br0"}));
    // Cinnamon's _doUpgrade keeps generic values but resets these three to their defaults.
    MockNative.settingsSeed={"saved-choices":saved};const b=make(402);await flush();
    eq(b.temperatureSensor,"hwmon:board:temp3");eq(b.networkInterface,"iface:br0");eq(b.refreshInterval,10);
    b.settings.externalChange("network-interface","auto");const later=b.settings.getValue("saved-choices");assert(!("network-interface" in later));
    b.on_applet_removed_from_panel();await flush();
    MockNative.settingsSeed={"saved-choices":later};const c=make(403);await flush();eq(c.networkInterface,"auto");eq(c.refreshInterval,10);
    c.on_applet_removed_from_panel();await flush();
  });
  test("A different disk reusing the same sdX name gets its own popup rows", () => {
    const disk=(stableId:string):any=>({...snapshot(),storage:{...storageFixture(),devices:[{major:8,minor:0,name:"sda",stableId,readBytesPerSecond:1,writeBytesPerSecond:2,readsPerSecond:1,writesPerSecond:1,utilizationPercent:1,readBytesTotal:1,writeBytesTotal:1,readLatencyMs:null,writeLatencyMs:null}]}});
    const m:any=menu(),ids=():string[]=>Array.from(m.rows.values()).map((row:any)=>row.metricId).filter((id:any)=>id?.startsWith("storage.device."));
    m.receive(disk("by-id:usb-A"),opts);m.toggle();m.toggle();m.receive(disk("by-id:usb-B"),opts);m.toggle();
    assert(ids().length>0&&ids().every(id=>id.includes("usb-B")),ids().join());
    // Latency has no value while a disk is idle; the row still belongs there.
    assert(ids().includes(CinnaMetrics.metricIdForStorageDevice("by-id:usb-B","read.latency")));m.destroy();
  });

  test("A setting change re-delivered as an identical panel-layout does not refresh twice", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,404);await flush();a.receive(snapshot());
    let presents=0;const original=a.present.bind(a);a.present=(s:any)=>{presents++;original(s);};
    // Cinnamon compares arrays by identity, so every change also fires panel-layout.
    a.settings.externalChange("panel-spacing",4);a.settings.externalChange("panel-layout",a.settings.getValue("panel-layout"));
    eq(presents,1);a.settings.externalChange("panel-layout",a.layout().slice(1));eq(presents,2);
    a.on_applet_removed_from_panel();await flush();
  });
  test("Unchanged hardware writes nothing to the settings file on the next start", async () => {
    const make=(id:number):any=>new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,id);
    const a=make(405);await flush();a.receive(snapshot());a.receive(snapshot());
    const values=Object.fromEntries(a.settings.values),options=["temperature-sensor","network-interface"].map(k=>a.settings.getOptions(k));
    a.on_applet_removed_from_panel();await flush();
    MockNative.settingsSeed=values;const b=make(406);b.settings.data["temperature-sensor"].options=options[0];b.settings.data["network-interface"].options=options[1];
    const writes=MockNative.settingsWrites;b.receive(snapshot());b.receive(snapshot());eq(MockNative.settingsWrites,writes);
    b.on_applet_removed_from_panel();await flush();
  });
  test("A missing optional helper is not started again on every sample", async () => {
    const r=new CinnaMetrics.FileReader(),sp=imports.gi.Gio.Subprocess,original=sp.new;let attempts=0;
    sp.new=(argv:string[],flags:number)=>{attempts++;return original(argv,flags);};
    try{for(let i=0;i<5;i++)eq(await r.runCommand!(["absent-helper"]),null);}finally{sp.new=original;}
    eq(attempts,1);r.dispose();
  });
  test("A mount name that is not valid UTF-8 does not hide every filesystem", async () => {
    const bytes=new Uint8Array([97,0xe9,98]),array=imports.byteArray,original=array.toString;MockNative.gio.set("/latin1",bytes);
    array.toString=(value:any)=>{if(value===bytes)throw new Error("malformed UTF-8 character sequence");return original(value);};
    const r=new CinnaMetrics.FileReader();try{eq(await r.readText("/latin1"),"a\uFFFDb");}finally{array.toString=original;}r.dispose();
  });
  test("A compositor flag that never clears cannot stop sampling", async () => {
    const host=new Host();let reads=0,consumed=0;
    const loop=new CinnaMetrics.SamplingLoop(host,async()=>++reads,()=>{consumed++;},error=>{throw error;},()=>true);
    loop.start(5);eq(reads,0);for(let i=0;i<30&&!consumed;i++){host.time+=host.lastDelay;host.run();await flush();}
    eq(consumed,1);eq(host.lastDelay,5000);loop.stop();
  });
  test("The next sample can be brought forward without adding one", async () => {
    const host=new Host();let reads=0;const loop=new CinnaMetrics.SamplingLoop(host,async()=>++reads,()=>{},error=>{throw error;});
    loop.sampleSoon();eq(host.scheduled.size,0);loop.start(5);await flush();eq(host.lastDelay,5000);
    host.time=4000;loop.sampleSoon(100);eq(host.lastDelay,100);eq(host.scheduled.size,1);host.run();await flush();eq(reads,2);eq(host.lastDelay,5000);
    host.time=8000;host.run();loop.sampleSoon(100);await flush();eq(reads,3);eq(host.lastDelay,1000);eq(host.scheduled.size,1);loop.stop();
  });
  test("A sample brought forward never measures CPU and network over less than one second", async () => {
    const host=new Host(),starts:number[]=[];const loop=new CinnaMetrics.SamplingLoop(host,async()=>{starts.push(host.time);},()=>{},error=>{throw error;});
    loop.start(5);await flush();host.time=200;loop.sampleSoon();eq(host.lastDelay,800);host.time=1000;host.run();await flush();
    // Opening and closing the popup repeatedly must not shrink the window either.
    for(let i=0;i<5;i++){host.time+=50;loop.sampleSoon();}
    host.time+=host.lastDelay;host.run();await flush();eq(starts.join(),"0,1000,2000");
    loop.setInterval(1);host.time=2950;loop.sampleSoon();eq(host.lastDelay,100);loop.stop();
  });
  test("A hidden sensor refreshed after a while is not reported as a sudden rise", async () => {
    const r=new Reader(),base="/sys/class/hwmon/hwmon0";r.dirs.set("/sys/class/hwmon",["hwmon0"]);r.dirs.set(base,["temp1_input"]);
    r.files.set(`${base}/name`,"nvme\n");r.files.set(`${base}/temp1_input`,"40000\n");
    const provider=new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()),e=new CinnaMetrics.AlertEvaluator(),reg=new CinnaMetrics.MetricRegistry(),i18n=new CinnaMetrics.I18n();
    const step=async(time:number,needed:boolean):Promise<[number,boolean]>=>{r.now=time;const hardware=await provider.sample(()=>needed);
      const s:any={...snapshot(),hardware,timestamp:time};reg.update(s,opts,i18n);const states=e.evaluate(s,reg,opts,CinnaMetrics.defaultAlertOptions(),true);
      return [hardware.sensors[0].value!,states.get(CinnaMetrics.metricIdForSensor(hardware.sensors[0].sensor.id))!.spike];};
    await step(1,false);r.files.set(`${base}/temp1_input`,"58000\n");
    for(const time of [6,11,16])eq((await step(time,false)).join(),"40,false");
    eq((await step(17,true)).join(),"58,false");r.files.set(`${base}/temp1_input`,"75000\n");eq((await step(22,true)).join(),"75,true","a real rise still pulses");
  });
  test("A hidden GPU or average CPU temperature refreshed after a while is not a sudden rise", async () => {
    const r=new Reader(),hw="/sys/class/hwmon/hwmon0",drm="/sys/class/drm/card0/device",gpuHw=`${drm}/hwmon/hwmon1`;
    r.dirs.set("/sys/class/hwmon",["hwmon0"]);r.dirs.set(hw,["temp1_input"]);r.files.set(`${hw}/name`,"coretemp\n");
    r.dirs.set("/sys/class/drm",["card0"]);r.files.set(`${drm}/vendor`,"0x1002\n");r.files.set(`${drm}/uevent`,"DRIVER=amdgpu\nPCI_SLOT_NAME=0000:01:00.0\n");
    r.dirs.set(`${drm}/hwmon`,["hwmon1"]);r.dirs.set(gpuHw,["temp1_input"]);
    const heat=(value:string)=>{r.files.set(`${hw}/temp1_input`,value);r.files.set(`${gpuHw}/temp1_input`,value);};heat("40000\n");
    const m=new CinnaMetrics.SensorManager(r),e=new CinnaMetrics.AlertEvaluator(),reg=new CinnaMetrics.MetricRegistry(),i18n=new CinnaMetrics.I18n();
    const step=async(time:number,everything:boolean):Promise<string>=>{r.now=time;const s=await m.sample("auto",{everything,metrics:new Set()});reg.update(s,opts,i18n);
      const states=e.evaluate(s,reg,opts,CinnaMetrics.defaultAlertOptions(),true),gpu=s.gpu!.devices[0];
      return [gpu.temperatureCelsius,states.get(CinnaMetrics.metricIdForGpu(gpu.id,"temperature"))!.spike,
        CinnaMetrics.cpuAverageTemperature(s.hardware.sensors),states.get("temperature.cpu.average")!.spike].join();};
    await step(1,false);await step(2,false);heat("58000\n");
    for(const time of [7,12,17])eq(await step(time,false),"40,false,40,false");
    eq(await step(18,true),"58,false,58,false");heat("75000\n");eq(await step(23,true),"75,true,75,true","a real rise still pulses");
  });
  test("An amdgpu fan under automatic control is read, not reported as disabled", async () => {
    // amdgpu answers 0 in fan1_enable for "automatic", its default, instead of the hwmon meaning "sensor off".
    const r=hwReader();r.files.set(`${hwbase}/name`,"amdgpu\n");r.files.set(`${hwbase}/fan1_input`,"1450\n");addHwFile(r,"fan1_enable","0\n");
    const fan=(await new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry()).sample()).sensors.find(x=>x.sensor.kind==="fan")!;
    eq(fan.status,"ok");eq(fan.value,1450);
  });
  test("The tooltip name of total RAM is translated", () => {
    const i18n=new CinnaMetrics.I18n();i18n.tr=(message:string)=>`<${message}>`;const s=snapshot();
    const text=CinnaMetrics.formatTooltipSummary(s,opts,[CinnaMetrics.defaultPanelMetric("memory.total.bytes")],registryFor(s),i18n,{version:"0",refreshInterval:5} as any);
    assert(text.includes("<RAM total>"),text);
  });
  test("Frequencies and energies that round up to the next unit use it", () => {
    eq(CinnaMetrics.formatFrequency(999.4),"999 MHz");eq(CinnaMetrics.formatFrequency(999.6),"1.00 GHz");eq(CinnaMetrics.formatFrequency(9999.9),"10.0 GHz");
    eq(CinnaMetrics.formatFrequency(999.996,2),"1.00 GHz");eq(CinnaMetrics.formatFrequency(999.6,1),"999.6 MHz");
    eq(CinnaMetrics.formatEnergy(999.96),"1.0 kJ");eq(CinnaMetrics.formatEnergy(3500),"3.5 kJ");
  });
  test("Powercap ignores the MMIO copy of a package and the nested path of the same zone", async () => {
    const r=new Reader(),root="/sys/class/powercap";
    r.dirs.set(root,["intel-rapl","intel-rapl:0","intel-rapl-mmio","intel-rapl-mmio:0"]);
    r.dirs.set(`${root}/intel-rapl`,["intel-rapl:0"]);r.dirs.set(`${root}/intel-rapl-mmio`,["intel-rapl-mmio:0"]);
    const zones=[`${root}/intel-rapl:0`,`${root}/intel-rapl/intel-rapl:0`,`${root}/intel-rapl-mmio:0`,`${root}/intel-rapl-mmio/intel-rapl-mmio:0`];
    const energy=(value:string)=>{for(const zone of zones){r.dirs.set(zone,[]);r.files.set(`${zone}/name`,"package-0\n");r.files.set(`${zone}/energy_uj`,value);}};
    energy("1000000");r.now=1;const p=new CinnaMetrics.PowercapProvider(r);await p.sample();
    energy("16000000");r.now=2;const s=await p.sample();assert(s);eq(s.domains.length,1);near(s.domains[0].powerWatts!,15);near(s.packagePowerWatts!,15);
  });
  test("A sleeping GPU is not woken by its hwmon sensors", async () => {
    const r=new Reader(),root="/sys/class/hwmon",base=`${root}/hwmon0`;r.dirs.set(root,["hwmon0"]);
    r.dirs.set(base,["name","temp1_input","temp1_label"]);r.files.set(`${base}/name`,"amdgpu\n");r.files.set(`${base}/temp1_input`,"45000\n");
    r.links.set(`${base}/device`,"/sys/devices/pci0000:00/0000:03:00.0");r.files.set(`${base}/device/power/runtime_status`,"suspended\n");
    const p=new CinnaMetrics.HwmonProvider(r,new CinnaMetrics.SensorRegistry());
    const asleep=(await p.sample()).sensors[0];eq(asleep.status,"suspended");eq(asleep.value,null);assert(!r.reads.includes(`${base}/temp1_input`));
    r.files.set(`${base}/device/power/runtime_status`,"active\n");const awake=(await p.sample()).sensors[0];eq(awake.status,"ok");near(awake.value!,45);
  });
  test("Sensors nobody is looking at are refreshed in the background, visible ones every sample", async () => {
    const r=new Reader(),root="/sys/class/hwmon";r.dirs.set(root,["hwmon0","hwmon1"]);r.now=1;
    for(const [n,name] of [["hwmon0","coretemp"],["hwmon1","dell_smm"]]){r.dirs.set(`${root}/${n}`,["name","temp1_input"]);r.files.set(`${root}/${n}/name`,name);r.files.set(`${root}/${n}/temp1_input`,"40000\n");}
    const slow=`${root}/hwmon1/temp1_input`,m=new CinnaMetrics.SensorManager(r),panel={everything:false,metrics:new Set(["temperature.cpu.average"])};
    const count=():number=>r.reads.filter(path=>path===slow).length;
    const first=await m.sample("auto",panel);eq(count(),1);const slowId=first.hardware.sensors.find(s=>s.sensor.group==="dell_smm")!.sensor.id;
    r.files.set(slow,"70000\n");r.files.set(`${root}/hwmon0/temp1_input`,"55000\n");r.now=6;const second=await m.sample("auto",panel);eq(count(),1);
    near(second.hardware.sensors.find(s=>s.sensor.group==="coretemp")!.value!,55);eq(second.hardware.sensors.length,2);
    near((await m.sample("auto",{everything:false,metrics:new Set([`sensor:${slowId}`])})).hardware.sensors.find(s=>s.sensor.id===slowId)!.value!,70);eq(count(),2);
    await m.sample("auto",{everything:true,metrics:new Set()});eq(count(),3);r.now=40;await m.sample("auto",panel);eq(count(),4);m.dispose();
  });
  test("The applet asks only for what is on screen and refreshes everything when the popup opens", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,407);await flush();a.receive(snapshot());
    a.settings.externalChange("temperature-sensor","cpu");a.settings.externalChange("panel-layout",[CinnaMetrics.defaultPanelMetric("temperature.selected"),{...CinnaMetrics.defaultPanelMetric("battery.BAT0.capacity"),enabled:false}]);
    const closed=a.sampleDemand();eq(closed.everything,false);eq(Array.from(closed.metrics).sort().join(),"sensor:cpu,temperature.selected");
    a.on_applet_clicked();eq(a.sampleDemand().everything,true);const soon=Array.from(MockNative.timers.values()).filter((t:any)=>t.ms>0&&t.ms<=1000);eq(soon.length,1);
    a.on_applet_clicked();a.on_applet_removed_from_panel();await flush();eq(MockNative.timers.size,0);
  });
  test("Encrypted btrfs volumes and over-mounted paths use the filesystem that is really visible", async () => {
    const r=new Reader();r.now=1;const uuid="luks-6f0c2f0a-1111-2222-3333-444455556666";
    r.files.set("/proc/diskstats","253 0 dm-0 100 0 2000 10 50 0 1000 20 0 500 600\n");r.links.set("/sys/class/block/dm-0","/sys/devices/virtual/block/dm-0");
    r.files.set("/sys/class/block/dm-0/dm/name",`${uuid}\n`);
    r.files.set("/proc/self/mountinfo",`20 1 0:30 / / rw - btrfs /dev/mapper/other rw\n36 20 0:42 / /data rw - btrfs /dev/mapper/${uuid} rw\n37 20 8:1 / /mnt/x rw - ext4 /dev/sda1 rw\n38 20 8:17 / /mnt/x ro - iso9660 /dev/sdb1 ro\n`);
    for(const path of ["/","/data","/mnt/x"])r.filesystems.set(path,{totalBytes:1000,freeBytes:400});
    const s=await new CinnaMetrics.StorageProvider(r).sample();assert(s);
    eq(CinnaMetrics.storageDeviceTitle(s.devices[0],s,new CinnaMetrics.I18n()),"/data (dm-0)");
    const x=s.mounts!.filter(mount=>mount.path==="/mnt/x");eq(x.length,1);eq(x[0].fsType,"iso9660");eq(x[0].readOnly,true);
  });
  test("Choosing another temperature sensor is not reported as a sudden rise", () => {
    const e=new CinnaMetrics.AlertEvaluator(),reg=new CinnaMetrics.MetricRegistry(),i18n=new CinnaMetrics.I18n(),alerts=CinnaMetrics.defaultAlertOptions();
    const at=(timestamp:number,cool:number,warm:number):any=>({...snapshot(20,[reading(cool,"ok",sensor("cool","board","A")),reading(warm,"ok",sensor("warm","board","B"))]),timestamp});
    const pick=(id:string):any=>({...opts,temperatureSensor:id});
    reg.update(at(1,40,62),pick("cool"),i18n);e.evaluate(at(1,40,62),reg,pick("cool"),alerts,true);
    eq(e.evaluate(at(6,40,62),reg,pick("warm"),alerts,true).get("temperature.selected")!.spike,false);
    eq(e.evaluate(at(11,40,74),reg,pick("warm"),alerts,true).get("temperature.selected")!.spike,true);
  });
  test("Steady alerts and popup rows do not touch style or accessibility on every sample", () => {
    let changes=0;const actor={add_style_class_name(){changes++;},remove_style_class_name(name:string){if(name==="cinnametrics-alert-critical")changes+=10;}};
    CinnaMetrics.applyAlertSeverity(actor,{severity:"critical",spike:false});eq(changes,1);
    const m:any=menu();m.receive(snapshot(),opts);m.toggle();const names:string[]=[],target=m.rows.get("cpu").item.actor;let current=target.accessible_name;
    Object.defineProperty(target,"accessible_name",{configurable:true,get:()=>current,set:(value:string)=>{if(value!==current)names.push(value);current=value;}});
    m.receive(snapshot(),opts);m.receive(snapshot(),opts);eq(names.length,0);m.destroy();
  });
  test("Tiny negative readings never show as minus zero", () => {
    eq(CinnaMetrics.formatPower(-0.01),"0.0 W");eq(CinnaMetrics.formatVoltage(-0.001),"0.00 V");eq(CinnaMetrics.formatCurrent(-0.001),"0.00 A");eq(CinnaMetrics.formatCurrent(-1.25),"-1.25 A");
  });
  test("A wireless mouse battery keeps its identity when it reconnects", async () => {
    async function id(name:string,serial:string|null,scope="Device"){const r=new Reader(),base=`/sys/class/power_supply/${name}`;r.dirs.set("/sys/class/power_supply",[name]);
      for(const [k,v] of Object.entries({type:"Battery",scope,model_name:"Wireless Mouse",capacity:"55",status:"Discharging",...(serial?{serial_number:serial}:{})}))r.files.set(`${base}/${k}`,`${v}\n`);
      return (await new CinnaMetrics.BatteryProvider(r).sample())!.batteries[0].id;}
    eq(await id("hidpp_battery_0","4b-11"),await id("hidpp_battery_7","4b-11"));assert(await id("hidpp_battery_0","4b-11")!==await id("hidpp_battery_0","4b-22"));
    eq(await id("BAT0","x","System"),"BAT0");eq(await id("hidpp_battery_3",null),"hidpp_battery_3");
  });
  test("The organizer offers the same formats per metric kind as the applet", () => {
    const python=require("node:fs").readFileSync(`${MockNative.appletPath}/panel_model.py`,"utf8") as string;
    const kinds:CinnaMetrics.MetricValueKind[]=["percent","bytes","temperature","rate","rpm","iops","number","text","frequency","power","voltage","current","energy","duration","dbm","mbps","latency"];
    for(const kind of kinds)eq(new RegExp(`'${kind}': \\[([^\\]]*)\\]`).exec(python)?.[1].replace(/ /g,""),CinnaMetrics.compatibleMetricFormats(kind).join(),kind);
  });

  test("Battery, CPU clocks and the radio link are not re-read on every sample while hidden", async () => {
    const r=new Reader(),bat="/sys/class/power_supply/BAT0",freq="/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq";r.now=1;
    r.files.set("/proc/stat",cpuA);r.files.set("/proc/net/dev",netText("wlan0"));r.links.set("/sys/class/net/wlan0/phy80211","/sys/class/ieee80211/phy0");
    r.dirs.set("/sys/class/power_supply",["BAT0"]);r.files.set(`${bat}/type`,"Battery\n");r.files.set(`${bat}/capacity`,"80\n");r.files.set(`${bat}/status`,"Discharging\n");
    for(const cpu of ["cpu0","cpu1"])r.files.set(`/sys/devices/system/cpu/${cpu}/cpufreq/scaling_cur_freq`,"1400000\n");
    let radio=0;const link=r.readLink.bind(r);r.readLink=async path=>{if(path.endsWith("phy80211"))radio++;return link(path);};
    const count=(path:string):number=>r.reads.filter(item=>item===path).length,m=new CinnaMetrics.SensorManager(r),idle={everything:false,metrics:new Set(["cpu.total.usage"])};
    for(let i=0;i<4;i++){await m.sample("auto",idle);r.now+=5;}
    eq(count(`${bat}/capacity`),2);eq(count(freq),1);eq(radio,1);
    r.files.set(`${bat}/capacity`,"7\n");const hidden=await m.sample("auto",idle);eq(hidden.battery!.batteries[0].capacityPercent,80);near(hidden.cpu!.frequencyAverageMHz!,1400);eq(hidden.network!.interfaces[0].wireless,true);
    r.now+=1;const shown=await m.sample("auto",{everything:false,metrics:new Set(["battery.BAT0.capacity","cpu.core.cpu0.frequency"])});eq(shown.battery!.batteries[0].capacityPercent,7);eq(count(freq),2);
    m.requestRescan();r.now+=1;await m.sample("auto",idle);eq(count(`${bat}/capacity`),4);m.dispose();
  });

  test("Restoring defaults keeps the internal state, so a later customization survives a restart", async () => {
    const start=(id:number):any=>new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,id);
    const a=start(420);await flush();a.receive(snapshot());a.receive(snapshot());
    const metrics=a.settings.getValue("metric-catalog").length;eq(metrics>0,true);eq(a.panelLayoutVersion,4);
    const defaults=Object.fromEntries(Object.keys(a.settings.data).filter(key=>"default" in a.settings.data[key]).map(key=>[key,a.settings.getDefaultValue(key)]));
    a.settings.externalReplace(defaults);
    eq(a.panelLayoutVersion,4,"layout version");eq(a.settings.getValue("metric-catalog").length,metrics,"catalog");
    a.writePanelLayout(a.layout().slice(0,2));const saved=Object.fromEntries(a.settings.values);a.on_applet_removed_from_panel();await flush();
    MockNative.settingsSeed=saved;const b=start(421);await flush();eq(b.layout().length,2,"layout after restart");b.on_applet_removed_from_panel();await flush();
  });
  test("Importing settings from an older layout version migrates them at once and keeps this machine's catalog", async () => {
    const a:any=new CinnaMetricsApplet({uuid:"cinnametrics@mykesarria",path:MockNative.appletPath},0,32,422);await flush();a.receive(snapshot());a.receive(snapshot());
    const catalog=JSON.stringify(a.settings.getValue("metric-catalog"));
    const old={...a.layout()[0],metric:"temperature.selected",precision:2};
    a.settings.externalReplace({"panel-layout-version":2,"panel-layout":[old],"metric-catalog":[{id:"other.machine",label:"x",shortLabel:"x",kind:"number"}]});
    eq(a.panelLayoutVersion,4);eq(a.layout().length,1);eq(a.layout()[0].precision,2);eq(JSON.stringify(a.settings.getValue("metric-catalog")),catalog);
    a.on_applet_removed_from_panel();await flush();
  });

  test("Popup readings stay readable, and are not announced as clickable, when clicks are off", () => {
    const service=iconService(), m:any=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service,appearance,()=>{});
    const rows=Array.from(m.rows.values()) as any[],dimmed=():number=>rows.filter(row=>row.item.actor.pseudoClasses?.has("insensitive")).length;
    const pinnable=rows.filter(row=>row.metricId);eq(pinnable.length>0,true);eq(dimmed(),0,"read-only rows by default");
    m.setInteraction({...CinnaMetrics.DEFAULT_POPUP_INTERACTION,clickToggle:false});eq(dimmed(),0);eq(pinnable[0].item.actor.reactive,false);
    eq(pinnable.filter(row=>/Click to/.test(row.item.actor.accessible_name)).length,0);
    m.setInteraction(CinnaMetrics.DEFAULT_POPUP_INTERACTION);assert(/Click to/.test(pinnable[0].item.actor.accessible_name));m.destroy();service.dispose();
  });
  test("Hidden popup icons give back their column, so titles align with readings", () => {
    const service=iconService(), m:any=new CinnaMetrics.MetricsMenu({},0,new CinnaMetrics.I18n(),opts,()=>{},service);
    const heading=():any=>Array.from(m.columnIcons ?? [])[0] ?? {};
    m.setAppearance({...appearance,popupIcons:false});eq(heading().fixedWidth,0);
    m.group(m.menu,"late","Late device");const late=Array.from(m.columnIcons).pop() as any;eq(late.fixedWidth,0,"group created while hidden");
    m.setAppearance(appearance);eq(heading().fixedWidth,-1);eq(late.fixedWidth,-1);m.destroy();service.dispose();
  });

  test("Every number in the settings window is visible at its default", () => {
    const schema=JSON.parse(require("node:fs").readFileSync(`${MockNative.appletPath}/settings-schema.json`,"utf8"));
    // XApp's spin button never draws its text when the value and the minimum are both 0.
    for(const [key,item] of Object.entries(schema) as [string,any][]){
      if(item.type==="spinbutton")eq(item.min>0||item.default>0,true,key);
      if(item.type==="combobox")eq(Object.values(item.options).includes(item.default),true,key);
    }
    eq(Object.values(schema["icon-size"].options).every(Number.isInteger),true);eq(schema["icon-size"].options.Automatic,0);
  });

  async function run(): Promise<void> {
    let passed=0, failed=0;
    for(const [name,fn] of tests) {
      try { await fn(); passed++; console.log(`ok ${passed} - ${name}`); }
      catch(error) { failed++; process.exitCode=1; console.log(`not ok - ${name}\n  ${error}`); }
    }
    if(failed) console.log(`\n${failed} tests FAILED`);
    console.log(`\n${passed} tests passed. UI tests use native API doubles; no real Cinnamon session was available.`);
  }
  run().catch(error=>{console.error(error);process.exitCode=1;});
}
