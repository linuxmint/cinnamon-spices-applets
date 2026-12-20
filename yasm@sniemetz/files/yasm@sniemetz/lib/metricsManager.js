const { CircularBuffer } = imports.lib.sparkline;
const { HISTORY_SIZE, DEFAULT_INTERVAL_SEC } = imports.lib.constants;
const { parseList } = imports.lib.util;
const fileutil   = imports.lib.fileutil;
const BatteryLog = imports.lib.batteryLog;
const GLib       = imports.gi.GLib;

const UptimeMetric  = imports.lib.metrics.uptime;
const BatteryMetric = imports.lib.metrics.battery;
const CpuMetric     = imports.lib.metrics.cpu;
const MemoryMetric  = imports.lib.metrics.memory;
const DiskMetric    = imports.lib.metrics.disk;
const NetworkMetric = imports.lib.metrics.network;
const FanMetric     = imports.lib.metrics.fan;
const ProcessMetric = imports.lib.metrics.processes;
const GpuMetric     = imports.lib.metrics.gpu;

var MetricsManager = class MetricsManager {
  constructor(applet, onUpdate) {
    this._applet   = applet;
    this._onUpdate = onUpdate;
    this._prevCpuStat     = null;
    this._prevProcStats   = null;
    this._prevProcCpuStat = null;
    this._procScanner     = new ProcessMetric.ProcessScanner(fileutil);
    this._procIdleId      = 0;
    this._prevNetIfaces  = null;
    this._prevDiskstats  = null;
    this._prevTimestamp  = null;

    const sz = HISTORY_SIZE;
    this._history = {
      loadAvg:       new CircularBuffer(sz),
      batteryPct:    new CircularBuffer(sz),
      batteryW:      new CircularBuffer(sz),
      batteryDraw:   new CircularBuffer(sz),
      batteryCharge: new CircularBuffer(sz),
      cpuPct:        new CircularBuffer(sz),
      cpuPackageC:   new CircularBuffer(sz),
      memPct:        new CircularBuffer(sz),
      diskIo:        new CircularBuffer(sz),
      netRx:         new CircularBuffer(sz),
      netTx:         new CircularBuffer(sz),
      gpuPct:        new CircularBuffer(sz),
    };

    this._data = {};
    this._sub  = { df: null, nvidia: null };
    this._batTargets  = {};   // battery key -> {path, tempHwmon}
    this._batInFlight = {};   // battery key -> true while an async read is pending
    this._batResults  = {};   // battery key -> newest unconsumed reading

    this._batLogPath      = GLib.get_user_data_dir() + '/yasm/battery-log.jsonl';
    this._lastBatLogSec   = 0;
    this._batLogCache     = null;
    this._batLogCacheSec  = -1;
    this._lastProcSec     = 0;
    this._lastMemReadSec  = 0;
    this._lastFanReadSec  = 0;
    this._lastDfSec       = 0;
    this._lastNvidiaSec   = 0;
    this._prevGpuEnergy   = {};   // cardPath -> {uj, t} for energy-counter → watts
    this._prevRaplEnergyUj = null;
    this._prevRaplTimeSec  = null;
    BatteryLog.pruneOld(fileutil, this._batLogPath);

    this._cachedHwmonPaths = this._resolveHwmonPaths();
    this._hwmonPath        = this._cachedHwmonPaths[0] || null;
    this._cachedFanPaths   = this._resolveFanPaths();

    this._cachedGpus  = GpuMetric.findGpus(fileutil);
    // Detect laptop display once at startup (type=raw/platform/firmware = internal panel)
    this._hasDisplay  = this._detectDisplay();
    // Detect RAPL availability
    this._raplPath    = '/sys/class/powercap/intel-rapl:0/energy_uj';
    this._raplMaxPath = '/sys/class/powercap/intel-rapl:0/max_energy_range_uj';
    this._raplAvail   = fileutil.readFile(this._raplPath) !== null;

    // Pre-seed net interfaces so first collect() can compute delta rates immediately
    this._prevNetIfaces = NetworkMetric.read(fileutil);

    if (!applet._pollingPaused) this._fetchAsync();
  }

  // Is this tile enabled in settings? Read live, so toggling needs no restart.
  // Only expensive work (subprocesses, EC reads, /proc scans) is gated on it;
  // cheap /proc and /sys reads always run. Disabling a tile leaves a gap in
  // its history.
  _tileOn(key) {
    return !!this._applet[`_${key}Enabled`];
  }

  _resolveFanPaths() {
    const list    = parseList(this._applet._fanHwmonList);
    const enabled = list.filter(h => h.enabled);
    const valid   = enabled.filter(h => {
      const actual = (fileutil.readFile(`/sys/class/hwmon/hwmon${h.hwmon}/name`) || '').trim();
      return actual && (!h.name || actual === h.name);
    });
    if (valid.length > 0) return valid.map(h => `/sys/class/hwmon/hwmon${h.hwmon}`);
    return FanMetric.findFanChips(fileutil).map(c => c.path);
  }

  _resolveHwmonPaths() {
    const list    = parseList(this._applet._cpuHwmonList);
    const enabled = list.filter(h => h.enabled);
    const valid   = enabled.filter(h => {
      const actual = (fileutil.readFile(`/sys/class/hwmon/hwmon${h.hwmon}/name`) || '').trim();
      return actual && (!h.name || actual === h.name);
    });
    if (valid.length > 0) return valid.map(h => `/sys/class/hwmon/hwmon${h.hwmon}`);
    // Fallback: auto-discover if the settings list is empty or all entries are stale
    return CpuMetric.findCpuTempChips(fileutil).map(c => `/sys/class/hwmon/hwmon${c.hwmon}`);
  }

  _detectDisplay() {
    const GioFile = imports.gi.Gio.File;
    try {
      const dir = GioFile.new_for_path('/sys/class/backlight');
      const en  = dir.enumerate_children('standard::name', 0, null);
      let fi;
      while ((fi = en.next_file(null)) !== null) {
        const type = (fileutil.readFile(`/sys/class/backlight/${fi.get_name()}/type`) || '').trim();
        if (type === 'raw' || type === 'platform' || type === 'firmware') { en.close(null); return true; }
      }
      en.close(null);
    } catch(e) {}
    return false;
  }

  _readRaplWatts(nowSec) {
    if (!this._raplAvail) return null;
    const raw = fileutil.readFile(this._raplPath);
    if (!raw) return null;
    const uj = parseInt(raw.trim());
    if (isNaN(uj)) return null;
    const prev = this._prevRaplEnergyUj;
    const prevT = this._prevRaplTimeSec;
    this._prevRaplEnergyUj = uj;
    this._prevRaplTimeSec  = nowSec;
    if (prev === null || prevT === null) return null;
    const dt = nowSec - prevT;
    if (dt <= 0) return null;
    let deltaUj = uj - prev;
    if (deltaUj < 0) {
      // counter wrapped — use max_energy_range_uj
      const maxRaw = fileutil.readFile(this._raplMaxPath);
      const maxUj  = maxRaw ? parseInt(maxRaw.trim()) : 0;
      if (maxUj > 0) deltaUj += maxUj;
      else return null;
    }
    return deltaUj / dt / 1e6;
  }

  _batterySource() {
    const list    = parseList(this._applet._batteryList);
    const primary = list.find(b => b.enabled);
    return primary ? primary.device : 'auto';
  }

  // Devices to read: every enabled battery, or 'auto' when none is configured.
  _batteryKeys() {
    const devs = parseList(this._applet._batteryList).filter(b => b.enabled).map(b => b.device);
    return devs.length > 0 ? devs : ['auto'];
  }

  // Battery attributes come from the embedded controller; the first read
  // after the kernel cache expires costs 10-35 ms, so they are read off the
  // main loop. collect() consumes the result of the previous poll.
  _fetchBattery() {
    for (const key of this._batteryKeys()) {
      if (this._batInFlight[key]) continue;
      if (!this._batTargets[key]) this._batTargets[key] = BatteryMetric.resolveTarget(fileutil, key);
      const target = this._batTargets[key];
      if (!target) continue; // no battery (desktop); retried next poll
      this._batInFlight[key] = true;
      BatteryMetric.readAsync(fileutil, target, data => {
        this._batInFlight[key] = false;
        if (this._destroyed) return;
        if (data) this._batResults[key] = data;
        else delete this._batTargets[key]; // vanished: re-resolve next poll
      });
    }
  }

  _fetchAsync() {
    if (this._tileOn('battery')) this._fetchBattery();
    else this._batResults = {};
    const nowSec = Math.floor(Date.now() / 1000);
    if (!this._tileOn('disk')) {
      this._sub.df = null;
      this._lastDfSec = 0;   // refresh immediately when re-enabled
    } else if (nowSec - this._lastDfSec >= 60) {
      this._lastDfSec = nowSec;
      fileutil.spawnAsync(
        ['df', '-BG', '--output=source,size,avail,pcent,target'],
        out => { this._sub.df = out; }
      );
    }
    const gpuInterval = this._applet._refreshInterval || DEFAULT_INTERVAL_SEC;
    // nvidia-smi only while an NVIDIA GPU is awake: querying a runtime-suspended
    // dGPU would wake it. Suspended GPUs are reported from sysfs alone.
    const awake = this._cachedGpus.some(g => g.type === 'nvidia' && GpuMetric.isActive(fileutil, g.cardPath));
    if (!this._tileOn('gpu')) {
      this._sub.nvidia = null;
      this._lastNvidiaSec = 0;
    } else if (awake && nowSec - this._lastNvidiaSec >= gpuInterval) {
      this._lastNvidiaSec = nowSec;
      GpuMetric.readNvidiaAsync(fileutil, rows => { this._sub.nvidia = rows; });
    }
  }

  // Cumulative energy counter (µJ) → average watts since the previous poll.
  // null when the counter is missing, first sample, or it went backwards.
  _energyToWatts(key, uj, nowT) {
    if (uj == null) return null;
    const prev = this._prevGpuEnergy[key];
    this._prevGpuEnergy[key] = { uj, t: nowT };
    if (!prev || nowT <= prev.t || uj < prev.uj) return null;
    return Math.round((uj - prev.uj) / (nowT - prev.t) / 1e6);
  }

  collect() {
    if (this._destroyed) return;
    const now     = Date.now() / 1000;
    const elapsed = this._prevTimestamp
      ? (now - this._prevTimestamp)
      : (this._applet._refreshInterval || DEFAULT_INTERVAL_SEC);
    this._prevTimestamp = now;

    this._data.uptime = UptimeMetric.read(fileutil);
    if (this._data.uptime) this._history.loadAvg.push(this._data.uptime.load.avg1);

    // Newest battery reading(s) from the async fetch; none → keep last data.
    const batKeys = this._batteryKeys();
    if (!this._tileOn('battery')) {
      delete this._data.battery;
    } else if (!batKeys.some(k => this._batInFlight[k])) {
      const valid = batKeys.map(k => this._batResults[k]).filter(Boolean);
      for (const k of batKeys) delete this._batResults[k];
      if (valid.length > 0) {
        if (valid.length > 1) {
          const combined = Object.assign({}, valid[0]);
          combined.energyWh     = valid.reduce((s, d) => s + d.energyWh, 0);
          combined.energyFullWh = valid.reduce((s, d) => s + d.energyFullWh, 0);
          combined.capacityPct  = Math.round(valid.reduce((s, d) => s + d.capacityPct, 0) / valid.length);
          this._data.battery = combined;
        } else {
          this._data.battery = valid[0];
        }
        this._history.batteryPct.push(this._data.battery.capacityPct);
        this._history.batteryW.push(this._data.battery.powerW);
        this._history.batteryDraw.push(  this._data.battery.isCharging ? 0 : this._data.battery.powerW);
        this._history.batteryCharge.push(this._data.battery.isCharging ? this._data.battery.powerW : 0);
        const nowSec = Math.floor(Date.now() / 1000);
        if (nowSec - this._lastBatLogSec >= 15) {
          BatteryLog.appendEntry(fileutil, this._batLogPath, nowSec, this._data.battery.capacityPct, this._data.battery.powerW, this._data.battery.isCharging);
          this._lastBatLogSec = nowSec;
        }
      }
    }

    // CPU temps (hwmon) only feed the CPU tile; /proc/stat stays (cheap, and
    // the battery usage estimate needs cpuResult for RAPL watts).
    const cpuOn      = this._tileOn('cpu');
    const hwmonPaths = cpuOn ? this._cachedHwmonPaths : [];
    const cpuResult  = CpuMetric.read(fileutil, this._prevCpuStat, hwmonPaths[0] || null);
    if (cpuResult) {
      if (hwmonPaths.length > 1) {
        const allTemps = hwmonPaths.map(p => CpuMetric.readHwmonTemps(fileutil, p));
        cpuResult.packageC = Math.max(...allTemps.map(t => t.packageC));
        // Pick chip with most core temps (handles stale non-CPU entries in list)
        const best = allTemps.reduce((a, b) => b.coresC.length > a.coresC.length ? b : a);
        if (best.coresC.length > 0) cpuResult.coresC = best.coresC;
      }
      const procNow = Math.floor(Date.now() / 1000);
      if (procNow - this._lastProcSec > 60) {
        // Large gap = wake from suspend; reset baselines so stale data isn't used
        this._prevProcStats   = null;
        this._prevProcCpuStat = null;
      }
      if (!this._tileOn('cpu')) {
        // Process list only feeds the CPU tooltip
        this._procScanner.cancel();
        delete this._data.processes;
        this._prevProcStats = null;
        this._prevProcCpuStat = null;
      } else if (procNow - this._lastProcSec >= 5 && !this._procScanner.running) {
        // Sliced scan on idle callbacks; result lands in _data.processes
        // and shows from the next poll on.
        const ctx = { prevProcStats: this._prevProcStats, prevCpuStat: this._prevProcCpuStat,
                      currCpuStat: cpuResult.stat, numCores: cpuResult.numCores };
        const cpuStat = cpuResult.stat;
        this._lastProcSec = procNow;
        if (this._procScanner.start(ctx, res => {
          if (this._destroyed) return;
          this._prevProcStats   = res.currStats;
          this._prevProcCpuStat = cpuStat;
          this._data.processes  = res.topProcs;
        })) {
          this._procIdleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            if (this._procScanner.step()) return GLib.SOURCE_CONTINUE;
            this._procIdleId = 0;
            return GLib.SOURCE_REMOVE;
          });
        }
      }
      this._prevCpuStat = cpuResult.stat;
      this._numCores    = cpuResult.numCores;
      this._history.cpuPct.push(cpuResult.cpuPct);
      if (cpuOn) this._history.cpuPackageC.push(cpuResult.packageC);
      cpuResult.pkgWatt = this._readRaplWatts(Math.floor(Date.now() / 1000));
      this._data.cpu = cpuResult;
    }

    const nowSecM = Math.floor(Date.now() / 1000);
    if (nowSecM - this._lastMemReadSec >= 15) {
      this._data.memory = MemoryMetric.read(fileutil);
      this._lastMemReadSec = nowSecM;
      if (this._data.memory) this._history.memPct.push(this._data.memory.usedPct);
    }

    this._data.disk = DiskMetric.read(fileutil, this._sub.df);
    if (this._data.disk) {
      if (this._prevDiskstats) {
        this._data.diskRates = this._data.disk.diskstats.map(curr => {
          const prev = this._prevDiskstats.find(p => p.name === curr.name);
          return prev
            ? DiskMetric.computeDiskRate(prev, curr, elapsed)
            : { name: curr.name, readBytesPerSec: 0, writeBytesPerSec: 0 };
        });
        const enabledDisks = parseList(this._applet._diskList).filter(d => d.enabled).map(d => d.device);
        const totalBps = this._data.diskRates
          .filter(r => {
            const parent = DiskMetric.parentDevice(r.name);
            if (parent !== r.name) return false;
            return enabledDisks.length === 0 || enabledDisks.includes(parent);
          })
          .reduce((s, r) => s + r.readBytesPerSec + r.writeBytesPerSec, 0);
        this._history.diskIo.push(totalBps);
      } else {
        this._data.diskRates = [];
      }
      this._prevDiskstats = this._data.disk.diskstats;
    }

    const netIfaces = NetworkMetric.read(fileutil);
    if (this._prevNetIfaces) {
      this._data.netRates = netIfaces.map(curr => {
        const prev = this._prevNetIfaces.find(p => p.name === curr.name);
        return prev
          ? NetworkMetric.computeNetRate(prev, curr, elapsed)
          : { name: curr.name, rxBytesPerSec: 0, txBytesPerSec: 0 };
      });
      const enabledIfaces = parseList(this._applet._netList).filter(n => n.enabled).map(n => n.iface);
      const netForHistory = enabledIfaces.length > 0
        ? this._data.netRates.filter(r => enabledIfaces.includes(r.name))
        : this._data.netRates;
      const totalRx = netForHistory.reduce((s, r) => s + r.rxBytesPerSec, 0);
      const totalTx = netForHistory.reduce((s, r) => s + r.txBytesPerSec, 0);
      this._history.netRx.push(totalRx);
      this._history.netTx.push(totalTx);
    }
    this._prevNetIfaces = netIfaces;

    const nowSecF = Math.floor(Date.now() / 1000);
    if (!this._tileOn('fan')) {
      delete this._data.fan;
      this._lastFanReadSec = 0;
    } else if (nowSecF - this._lastFanReadSec >= 15) {
      this._data.fan = FanMetric.read(fileutil, this._cachedFanPaths);
      this._lastFanReadSec = nowSecF;
    }

    if (!this._tileOn('gpu')) {
      // All GPU reads (sysfs, hwmon name scan, nvidia-smi) only feed the GPU tile
      delete this._data.gpu;
      this._prevGpuEnergy = {};
    } else if (this._cachedGpus.length > 0) {
      let nvIdx = 0;
      const nowT = Date.now() / 1000;
      const results = this._cachedGpus.map(gpu => {
        if (gpu.type === 'amd') return GpuMetric.readAmd(fileutil, gpu);
        if (gpu.type === 'intel') {
          const r = GpuMetric.readIntel(fileutil, gpu);
          r.powerW = this._energyToWatts(gpu.cardPath, r.energyUj, nowT);
          return r;
        }
        if (gpu.type === 'nvidia') {
          const sync = GpuMetric.readNvidiaSync(fileutil, gpu);
          const row  = this._sub.nvidia ? this._sub.nvidia[nvIdx] : null;
          nvIdx++;
          return sync.active && row ? { ...sync, ...row, tempC: row.tempC != null ? row.tempC : sync.tempC } : sync;
        }
        return null;
      }).filter(Boolean);
      this._data.gpu = results;
      const discrete = results.find(g => g.type !== 'intel' && g.busyPct != null);
      if (discrete) {
        this._history.gpuPct.push(discrete.busyPct);
      } else {
        const intel = results.find(g => g.type === 'intel');
        if (intel) {
          if (intel.busyPct != null) this._history.gpuPct.push(intel.busyPct);
          else if (intel.maxMhz > 0) this._history.gpuPct.push(Math.round(intel.clockMhz / intel.maxMhz * 100));
        }
      }
    }

    // Compute ≈ AC usage from available sources
    if (this._data.battery && this._data.battery.isCharging) {
      const pkgWatt = (this._data.cpu && this._data.cpu.pkgWatt) || null;
      const gpuWatt = (this._data.gpu || []).reduce((s, g) => s + (g.powerW || 0), 0) || null;
      const dram    = 3;
      const display = this._hasDisplay ? 5 : 0;
      if (pkgWatt !== null) {
        this._data.battery.usageW      = pkgWatt + (gpuWatt || 0) + dram + display;
        this._data.battery.usageDetail = { pkgWatt, gpuWatt, dram, display, gpuOff: !this._tileOn('gpu') };
      } else {
        this._data.battery.usageW      = null;
        this._data.battery.usageDetail = null;
      }
      this._data.battery.raplAvail = this._raplAvail;
    }

    if (this._onUpdate) this._onUpdate(this._data, this._history);

    this._fetchAsync();
  }

  // Pause: stop work that outlives a poll. Timers live in the applet.
  pause() {
    if (this._procIdleId) { GLib.source_remove(this._procIdleId); this._procIdleId = 0; }
    this._procScanner.cancel();
  }

  // Resume: drop delta baselines so the first sample after a pause is not
  // averaged over the whole gap.
  resume() {
    this._prevCpuStat = this._prevProcStats = this._prevProcCpuStat = null;
    this._prevDiskstats = null;
    this._prevTimestamp = null;
    this._prevNetIfaces = NetworkMetric.read(fileutil);
    this._prevRaplEnergyUj = this._prevRaplTimeSec = null;
    this._prevGpuEnergy = {};
    this._lastProcSec = 0;
    this._fetchAsync();
  }

  // Mark the manager as abandoned. In-flight subprocess callbacks (df,
  // nvidia-smi) still fire against this instance's _sub dict,
  // but their results will no longer reach the UI because collect() and
  // the onUpdate callback both short-circuit on _destroyed. The orphan
  // is GC'd once all pending async callbacks have completed (a few
  // seconds at most). Call this before replacing a manager — see
  // applet.js _restartManager.
  finalize() {
    this._destroyed = true;
    this._onUpdate  = null;
    if (this._procIdleId) { GLib.source_remove(this._procIdleId); this._procIdleId = 0; }
    this._procScanner.cancel();
  }

  getNumCores() { return this._numCores || 1; }

  getBatSparklines() {
    const now = Math.floor(Date.now() / 1000);
    // Adapt window to actual log span when history is shorter than target
    const windowSec = (entries, targetSec) => {
      if (entries.length < 2) return targetSec;
      const span = now - entries[0].t;
      return span >= targetSec ? targetSec : Math.max(span, 60);
    };

    if (this._batLogCacheSec !== this._lastBatLogSec) {
      this._batLogCache    = BatteryLog.readWindow(fileutil, this._batLogPath, 21600);
      this._batLogCacheSec = this._lastBatLogSec;
    }
    const e6h = this._batLogCache;
    const w6h = windowSec(e6h, 21600);

    const last = e6h.length ? e6h[e6h.length - 1] : null;
    const currentChargeW = last && last.w > 0 ? last.w  : 0;
    const currentDrawW   = last && last.w < 0 ? -last.w : 0;

    const drawVals   = BatteryLog.timeSparklineWVals(e6h, 10800, HISTORY_SIZE, 'draw');
    const chargeVals = BatteryLog.timeSparklineWVals(e6h, 10800, HISTORY_SIZE, 'charge');

    const drawSamples = drawVals.filter(v => v != null);
    const avgDrawW = drawSamples.length >= 3
      ? drawSamples.reduce((s, v) => s + v, 0) / drawSamples.length : null;

    return {
      currentDrawW,
      currentChargeW,
      avgDrawW,
      pctVals:    BatteryLog.timeSparklineVals(e6h, w6h, HISTORY_SIZE),
      drawVals,
      chargeVals,
    };
  }

  getData()    { return this._data; }
  getHistory() { return this._history; }
};
