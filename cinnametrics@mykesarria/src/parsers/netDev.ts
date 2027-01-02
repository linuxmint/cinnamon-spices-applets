namespace CinnaMetrics {
  export function parseNetDev(text: string): ReadonlyMap<string, NetworkCounters> {
    const result = new Map<string, NetworkCounters>();
    for (const line of text.split("\n")) {
      const separator = line.lastIndexOf(":");
      if (separator < 0) continue;
      const name = line.slice(0, separator).trim();
      if (!name || name === "lo") continue;
      const fields = line.slice(separator + 1).trim().split(/\s+/).map(integer);
      if (fields.length < 16 || fields.some(value => value === null || value < 0)) continue;
      result.set(name, { rxBytes: fields[0]!, txBytes: fields[8]! });
    }
    return result;
  }
  export function calculateNetworkRate(previous: NetworkCounters, current: NetworkCounters, elapsed: number):
    { rx: number | null; tx: number | null } {
    if (!Number.isFinite(elapsed) || elapsed <= 0 || current.rxBytes < previous.rxBytes || current.txBytes < previous.txBytes)
      return { rx: null, tx: null };
    return { rx: (current.rxBytes - previous.rxBytes) / elapsed, tx: (current.txBytes - previous.txBytes) / elapsed };
  }
  export function parseDefaultRoutes(ipv4: string | null, ipv6: string | null): readonly DefaultRoute[] {
    const routes: DefaultRoute[] = [];
    for (const line of (ipv4 ?? "").split("\n")) {
      const f = line.trim().split(/\s+/);
      if (f.length < 8 || f[1] !== "00000000" || f[7] !== "00000000") continue;
      const flags = parseInt(f[3], 16), metric = Number(f[6]);
      if (Number.isFinite(flags) && (flags & 1) && !(flags & 0x200) && Number.isFinite(metric) && metric >= 0)
        routes.push({ name: f[0], metric, family: 4 });
    }
    for (const line of (ipv6 ?? "").split("\n")) {
      const f = line.trim().split(/\s+/);
      if (f.length !== 10 || !/^0{32}$/.test(f[0]) || f[1] !== "00" || f[3] !== "00") continue;
      const flags = parseInt(f[8], 16), metric = parseInt(f[5], 16);
      if (Number.isFinite(flags) && (flags & 1) && !(flags & 0x200) && Number.isFinite(metric))
        routes.push({ name: f[9], metric, family: 6 });
    }
    return routes;
  }
  /** A transparent heuristic, not a NetworkManager/policy-routing implementation. */
  export function selectNetworkInterfaces(interfaces: readonly NetworkInterface[], routes: readonly DefaultRoute[], selection: string): string[] {
    if (selection.startsWith("iface:")) {
      const name = selection.slice(6);
      return interfaces.some(item => item.name === name) ? [name] : [];
    }
    if (selection === "sum") return interfaces.map(item => item.name);
    const active = interfaces.filter(item => item.state === "up" || item.state === "unknown");
    const candidates = routes.filter(route => active.some(item => item.name === route.name)).slice();
    const physical = (name: string): boolean => active.some(item => item.name === name && item.physical);
    // "Automatic" should follow the preferred default route first. Physical
    // interfaces are only a tie-breaker; otherwise a lower-metric VPN/tunnel
    // can be incorrectly ignored in favour of Ethernet/Wi-Fi.
    candidates.sort((a, b) => a.metric - b.metric || a.family - b.family
      || Number(physical(b.name)) - Number(physical(a.name)) || a.name.localeCompare(b.name));
    if (candidates.length) return [candidates[0].name];
    const fallback = active.find(item => item.physical)
      ?? active.find(item => !/^(veth|docker|br-|virbr|vnet|cni|flannel|podman)/.test(item.name));
    return fallback ? [fallback.name] : [];
  }
  export function aggregateNetwork(interfaces: readonly NetworkInterface[], selected: readonly string[]): NetworkMetrics {
    const items = interfaces.filter(item => selected.indexOf(item.name) !== -1);
    const ready = items.length > 0 && items.every(item => item.rxBytesPerSecond !== null && item.txBytesPerSecond !== null);
    return { interfaces, selected,
      rxBytesTotal: items.length ? items.reduce((sum, item) => sum + item.rxBytes, 0) : null,
      txBytesTotal: items.length ? items.reduce((sum, item) => sum + item.txBytes, 0) : null,
      rxBytesPerSecond: ready ? items.reduce((sum, item) => sum + item.rxBytesPerSecond!, 0) : null,
      txBytesPerSecond: ready ? items.reduce((sum, item) => sum + item.txBytesPerSecond!, 0) : null };
  }
}
