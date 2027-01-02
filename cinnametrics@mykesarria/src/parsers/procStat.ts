namespace CinnaMetrics {
  export function parseProcStatAll(text: string): ReadonlyMap<string, CpuTimes> {
    const cpus = new Map<string, CpuTimes>();
    for (const line of text.split("\n")) {
      const match = /^(cpu\d*)\s+(.+)$/.exec(line.trim());
      if (!match) continue;
      const tokens = match[2].trim().split(/\s+/);
      if (tokens.length < 4) continue;
      const parsed = tokens.map(integer);
      if (parsed.some(value => value === null || value < 0)) continue;
      // guest and guest_nice are already included in user/nice. Never add them twice.
      const fields = (parsed as number[]).slice(0, 8);
      while (fields.length < 8) fields.push(0);
      cpus.set(match[1], { fields, idle: fields[3] + fields[4], total: fields.reduce((a, b) => a + b, 0) });
    }
    return cpus;
  }
  export function parseProcStat(text: string): CpuTimes | null { return parseProcStatAll(text).get("cpu") ?? null; }
  export function calculateCpuPercent(previous: CpuTimes, current: CpuTimes): number | null {
    const deltas = current.fields.map((value, i) => value - previous.fields[i]);
    // Linux documents that iowait may decrease. Clamp that field alone; other
    // counter regressions indicate reset/hotplug and require a new baseline.
    if (deltas.some((value, i) => !Number.isFinite(value) || (i !== 4 && value < 0))) return null;
    deltas[4] = Math.max(0, deltas[4]);
    const total = deltas.reduce((a, b) => a + b, 0);
    if (total <= 0) return null;
    return Math.max(0, Math.min(100, 100 * (total - deltas[3] - deltas[4]) / total));
  }
}
