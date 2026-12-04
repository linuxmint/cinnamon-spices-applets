// The card's own hwmon directory (device/hwmon/hwmonN), or null. Exposed by
// amdgpu, and by i915/xe on Arc dGPUs; many iGPUs have none.
function findHwmonPath(fileutil, cardPath) {
  if (typeof fileutil.listDir !== 'function') return null;
  const name = fileutil.listDir(`${cardPath}/device/hwmon`).find(n => /^hwmon\d+$/.test(n));
  return name ? `${cardPath}/device/hwmon/${name}` : null;
}

// Numeric sysfs read: parsed number, or null when the file is missing/garbage.
function _num(fileutil, path) {
  const raw = fileutil.readFile(path);
  if (raw == null) return null;
  const v = parseFloat(raw.trim());
  return isNaN(v) ? null : v;
}

function findGpus(fileutil) {
  const gpus = [];
  for (let i = 0; i < 8; i++) {
    const cardPath = `/sys/class/drm/card${i}`;
    const vendor = (fileutil.readFile(`${cardPath}/device/vendor`) || '').trim();
    if (!vendor) continue;
    const v = parseInt(vendor, 16);
    const type = v === 0x10de ? 'nvidia' : v === 0x1002 ? 'amd' : v === 0x8086 ? 'intel' : null;
    if (!type) continue;
    gpus.push({ id: i, cardPath, type, hwmonPath: findHwmonPath(fileutil, cardPath) });
  }
  // Discrete GPUs before Intel iGPU
  return gpus.sort((a, b) => (a.type === 'intel' ? 1 : 0) - (b.type === 'intel' ? 1 : 0));
}

function isOnAC(fileutil) {
  for (const name of ['AC', 'AC0', 'ACAD', 'ADP0', 'ADP1']) {
    if ((fileutil.readFile(`/sys/class/power_supply/${name}/online`) || '').trim() === '1')
      return true;
  }
  return false;
}

function isActive(fileutil, cardPath) {
  const s = (fileutil.readFile(`${cardPath}/device/power/runtime_status`) || '').trim();
  return s === '' || s === 'active'; // empty = no runtime PM (desktop), always active
}

function _hwmonTemp(fileutil, driverName) {
  for (let i = 0; i < 20; i++) {
    const base = `/sys/class/hwmon/hwmon${i}`;
    if ((fileutil.readFile(`${base}/name`) || '').trim() !== driverName) continue;
    const raw = parseInt(fileutil.readFile(`${base}/temp1_input`) || '0');
    if (raw > 0) return raw / 1000;
  }
  return null;
}

function readAmd(fileutil, gpu) {
  const active = isActive(fileutil, gpu.cardPath);
  const hw     = gpu.hwmonPath;
  const hwTemp = hw ? _num(fileutil, `${hw}/temp1_input`) : null;
  const tempC  = hwTemp != null && hwTemp > 0 ? hwTemp / 1000 : _hwmonTemp(fileutil, 'amdgpu');
  if (!active) return { ...gpu, active: false, tempC };
  const dev = `${gpu.cardPath}/device`;
  // hwmon: power in µW (average, else instantaneous), sclk in Hz. Missing → null.
  let powerUw = hw ? _num(fileutil, `${hw}/power1_average`) : null;
  if (powerUw == null && hw) powerUw = _num(fileutil, `${hw}/power1_input`);
  const freqHz = hw ? _num(fileutil, `${hw}/freq1_input`) : null;
  const busyPct   = parseInt(fileutil.readFile(`${dev}/gpu_busy_percent`)    || '0');
  const vramUsed  = parseInt(fileutil.readFile(`${dev}/mem_info_vram_used`)  || '0');
  const vramTotal = parseInt(fileutil.readFile(`${dev}/mem_info_vram_total`) || '1');
  return { ...gpu, active: true, tempC, busyPct,
    powerW:   powerUw != null && powerUw > 0 ? Math.round(powerUw / 1e6) : null,
    clockMhz: freqHz  != null && freqHz  > 0 ? Math.round(freqHz / 1e6)  : null,
    vramUsedMB:  Math.round(vramUsed  / 1024 / 1024),
    vramTotalMB: Math.round(vramTotal / 1024 / 1024) };
}

function readNvidiaSync(fileutil, gpu) {
  return { ...gpu, active: isActive(fileutil, gpu.cardPath), tempC: _hwmonTemp(fileutil, 'nvidia') };
}

// One nvidia-smi call, one CSV line per NVIDIA GPU (nvidia-smi enumeration
// order). cb(array|null); each entry: {deviceName, busyPct, vramUsedMB,
// vramTotalMB, tempC, powerW, clockMhz} with null for [N/A] fields.
function parseNvidiaSmi(out) {
  if (!out) return null;
  const num = s => { const v = parseFloat(s); return isNaN(v) ? null : v; };
  const rows = [];
  for (const line of out.trim().split('\n')) {
    const p = line.split(',').map(x => x.trim());
    if (p.length < 7) continue;
    const power = num(p[5]), clock = num(p[6]);
    rows.push({
      deviceName:  p[0] || null,
      busyPct:     num(p[1]),
      vramUsedMB:  num(p[2]),
      vramTotalMB: num(p[3]),
      tempC:       num(p[4]),
      powerW:      power != null ? Math.round(power) : null,
      clockMhz:    clock != null ? Math.round(clock) : null,
    });
  }
  return rows.length > 0 ? rows : null;
}

function readNvidiaAsync(fileutil, cb) {
  fileutil.spawnAsync(
    ['nvidia-smi',
     '--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,clocks.current.graphics',
     '--format=csv,noheader,nounits'],
    out => cb(parseNvidiaSmi(out))
  );
}

function readIntel(fileutil, gpu) {
  // gt_act_freq_mhz = actual clock (0-ish at idle); gt_cur_freq_mhz is the
  // *requested* clock and stays high when idle, so it is only a fallback.
  const act      = parseInt(fileutil.readFile(`${gpu.cardPath}/gt_act_freq_mhz`) || '');
  const clockMhz = !isNaN(act) ? act
                 : parseInt(fileutil.readFile(`${gpu.cardPath}/gt_cur_freq_mhz`) || '0');
  const maxMhz   = parseInt(fileutil.readFile(`${gpu.cardPath}/gt_max_freq_mhz`) || '0');
  // Arc dGPUs (i915/xe) may expose hwmon; iGPUs usually don't. Everything is
  // optional — missing files just leave the fields null.
  const hw  = gpu.hwmonPath;
  const t   = hw ? _num(fileutil, `${hw}/temp1_input`) : null;
  const eUj = hw ? _num(fileutil, `${hw}/energy1_input`) : null;
  return { ...gpu, active: true, clockMhz, maxMhz,
    tempC: t != null && t > 0 ? t / 1000 : null, energyUj: eUj };
}

const { _, padColumn } = typeof imports !== 'undefined' ? imports.lib.util : require('../util.js');

function formatPanel(g, sep = ' | ') {
  if (!g) return '—';
  if (!g.active) return _("susp.");
  // Keep the panel tile compact: only usage % + temperature.
  // VRAM and clock stay in the tooltip.
  const parts = [];
  const usage = g.busyPct != null ? `${g.busyPct}%` : (g.type === 'intel' ? _igpuUsage(g) : null);
  if (usage != null)     parts.push(usage);
  if (g.tempC   != null) parts.push(`${Math.round(g.tempC)}°C`);
  return parts.join(sep) || g.type.toUpperCase();
}

// Label text for the multi-GPU tile: custom (if enabled and non-blank after
// trimming and stripping trailing colons, capped at 6 chars) else the default.
// The colon is always appended by formatPanelMulti.
function _label(useCustom, text, fallback) {
  const t = useCustom ? (text || '').trim().replace(/:+$/, '').slice(0, 6).trim() : '';
  return t || fallback;
}

// iGPU usage text: busy %, else clock as % of max, else null (nothing shown).
function _igpuUsage(g) {
  if (g.busyPct != null) return `${g.busyPct}%`;
  if (g.clockMhz != null && g.maxMhz > 0) return `${Math.round(g.clockMhz / g.maxMhz * 100)}%`;
  return null;
}

// "d: Y% - ZZ°C | i: X%" when both GPUs exist and showIgpu is set; otherwise
// exactly formatPanel(dgpu). opts: {showIgpu, useCustom, labelI, labelD}
function formatPanelMulti(dgpu, igpu, opts) {
  const o = opts || {};
  if (!o.showIgpu || !dgpu || !igpu || dgpu === igpu || dgpu.type === 'intel') return formatPanel(dgpu);
  const usage = _igpuUsage(igpu);
  if (usage == null) return formatPanel(dgpu);
  return `${_label(o.useCustom, o.labelD, 'd')}: ${formatPanel(dgpu, ' - ')} | ${_label(o.useCustom, o.labelI, 'i')}: ${usage}`;
}

function formatTooltip(gpus) {
  const lines = [`<b>${_("GPU")}</b>`];
  (gpus || []).forEach((g, idx) => {
    if (idx > 0) lines.push('');
    const pairs = [];
    if (g.deviceName) pairs.push([_("Name:"),   g.deviceName]);
    else              pairs.push([_("Type:"),   g.type.toUpperCase()]);
    pairs.push([_("Status:"), g.active ? _("active") : _("suspended")]);
    if (g.tempC      != null) pairs.push([_("Temp:"),  `${g.tempC.toFixed ? g.tempC.toFixed(1) : g.tempC}°C`]);
    if (g.busyPct    != null) pairs.push([_("Busy:"),  `${g.busyPct}%`]);
    if (g.powerW     != null) pairs.push([_("Power:"), `${g.powerW}W`]);
    if (g.vramUsedMB != null) pairs.push([_("VRAM:"),  `${g.vramUsedMB} / ${g.vramTotalMB} MB`]);
    if (g.clockMhz)           pairs.push([_("Clock:"), `${g.clockMhz}${g.maxMhz ? ' / ' + g.maxMhz : ''} MHz`]);
    lines.push(...padColumn(pairs));
  });
  return lines.join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = { findGpus, findHwmonPath, isActive, readAmd, readNvidiaSync, readNvidiaAsync,
                     parseNvidiaSmi, readIntel, formatPanel, formatPanelMulti, formatTooltip };
}
