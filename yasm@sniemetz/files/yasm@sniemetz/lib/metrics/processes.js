const Gio = typeof imports !== 'undefined' ? imports.gi.Gio : null; // null under Node tests

function listProcPids() {
  const pids = [];
  try {
    const enumerator = Gio.File.new_for_path('/proc')
      .enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = enumerator.next_file(null)) !== null) {
      const name = info.get_name();
      if (/^\d+$/.test(name)) pids.push(name);
    }
    enumerator.close(null);
  } catch(e) {}
  return pids;
}

function parseProcStat(content) {
  const parenEnd = content.lastIndexOf(')');
  if (parenEnd === -1) return null;
  const comm = content.slice(content.indexOf('(') + 1, parenEnd);
  const rest = content.slice(parenEnd + 2).split(' ');
  // After state (rest[0]): ppid, pgrp, session, tty_nr, tpgid, flags,
  // minflt, cminflt, majflt, cmajflt, utime(11), stime(12)
  const utime = +rest[11];
  const stime = +rest[12];
  if (isNaN(utime) || isNaN(stime)) return null;
  return { comm, utime, stime };
}

function cpuSum(stat) {
  return stat.user + stat.nice + stat.system + stat.idle +
         stat.iowait + stat.irq + stat.softirq + stat.steal;
}

// Top-10 by CPU% from two samples. prev* may be null on the first scan.
function computeTop(currStats, prevProcStats, prevCpuStat, currCpuStat, numCores) {
  if (!(prevProcStats && prevCpuStat && currCpuStat)) return [];
  const deltaTotal = cpuSum(currCpuStat.total) - cpuSum(prevCpuStat.total);
  if (!(deltaTotal > 0)) return [];
  const nc = numCores || 1;
  return Object.keys(currStats)
    .map(pid => {
      const curr = currStats[pid];
      const prev = prevProcStats[pid];
      const deltaCpu = prev
        ? Math.max(0, (curr.utime + curr.stime) - (prev.utime + prev.stime))
        : 0;
      return { pid, comm: curr.comm, cpuPct: nc * 100 * deltaCpu / deltaTotal };
    })
    .filter(p => p.cpuPct >= 0.05)
    .sort((a, b) => b.cpuPct - a.cpuPct)
    .slice(0, 10);
}

// Blocking full scan (~10 ms with a few hundred processes). Kept for tests
// and tools; the applet uses ProcessScanner so the shell main loop is never
// blocked for a whole scan.
function read(fileutil, prevProcStats, prevCpuStat, currCpuStat, numCores) {
  const pids = listProcPids();
  const currStats = {};
  for (const pid of pids) {
    const content = fileutil.readFile(`/proc/${pid}/stat`);
    if (!content) continue;
    const stat = parseProcStat(content);
    if (stat) currStats[pid] = stat;
  }
  return { topProcs: computeTop(currStats, prevProcStats, prevCpuStat, currCpuStat, numCores), currStats };
}

// /proc enumerator as {next() -> name|null, close()}.
function openProcEnumerator() {
  const en = Gio.File.new_for_path('/proc')
    .enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
  return {
    next() { const i = en.next_file(null); return i ? i.get_name() : null; },
    close() { try { en.close(null); } catch(e) {} },
  };
}

const SCAN_CHUNK = 64; // /proc entries handled per main-loop slice (~1.5 ms)

// Incremental /proc scan. The kernel offers no per-process CPU summary, so
// every pid still has to be read, but in small slices so each one stays far
// below a frame. step() does one slice and returns true while more remain;
// the applet drives it from low-priority idle callbacks (tests loop on it).
var ProcessScanner = class ProcessScanner {
  constructor(fileutil, openEnum) {
    this._fileutil = fileutil;
    this._openEnum = openEnum || openProcEnumerator;
    this._en = null;
    this._ctx = null;
    this._stats = null;
    this._cb = null;
  }

  get running() { return this._en !== null; }

  // ctx: {prevProcStats, prevCpuStat, currCpuStat, numCores}; cb({topProcs, currStats})
  start(ctx, cb) {
    if (this._en) return false;
    try { this._en = this._openEnum(); } catch(e) { this._en = null; return false; }
    this._ctx = ctx; this._cb = cb; this._stats = {};
    return true;
  }

  cancel() {
    if (this._en) this._en.close();
    this._en = null; this._ctx = this._cb = this._stats = null;
  }

  step() {
    if (!this._en) return false;
    try {
      for (let n = 0; n < SCAN_CHUNK; n++) {
        const name = this._en.next();
        if (name === null) { this._finish(); return false; }
        if (!/^\d+$/.test(name)) continue;
        const content = this._fileutil.readFile(`/proc/${name}/stat`);
        if (!content) continue;
        const stat = parseProcStat(content);
        if (stat) this._stats[name] = stat;
      }
    } catch(e) { this.cancel(); return false; }
    return true;
  }

  _finish() {
    const { prevProcStats, prevCpuStat, currCpuStat, numCores } = this._ctx;
    const currStats = this._stats, cb = this._cb;
    const topProcs = computeTop(currStats, prevProcStats, prevCpuStat, currCpuStat, numCores);
    this.cancel();
    cb({ topProcs, currStats });
  }
}

const { _ } = typeof imports !== 'undefined' ? imports.lib.util : require('../util.js');

function formatTooltip(topProcs) {
  if (!topProcs || topProcs.length === 0) return '';
  const rows = topProcs.map(p =>
    `${p.comm.slice(0, 20).padEnd(20)} ${p.cpuPct.toFixed(1).padStart(5)}%`
  );
  return `<b>${_("Top processes")}</b>\n` + rows.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = { listProcPids, parseProcStat, computeTop, read, ProcessScanner, formatTooltip };
}
