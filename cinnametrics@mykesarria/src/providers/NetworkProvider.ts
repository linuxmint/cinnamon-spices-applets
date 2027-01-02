namespace CinnaMetrics {
  interface NetworkCapabilityCache { readonly index: string; readonly wireless: boolean; readonly speed: boolean; }

  export class NetworkProvider {
    private previous = new Map<string, { counters: NetworkCounters; index: string; time: number }>();
    private physicalCache = new Map<string, { value: boolean; radio: boolean; index: string; checked: number }>();
    private capabilityCache = new Map<string, NetworkCapabilityCache>();
    constructor(private readonly reader: SystemReader) {}
    async sample(selection = "auto"): Promise<NetworkMetrics | null> {
      const [{ text, time: now }, ipv4, ipv6, wirelessText] = await Promise.all([readCounter(this.reader, "/proc/net/dev"),
        this.reader.readText("/proc/net/route"), this.reader.readText("/proc/net/ipv6_route"), this.reader.readText("/proc/net/wireless")]);
      if (text === null) { this.previous.clear(); return null; }
      const counters = parseNetDev(text);
      const wireless = parseProcNetWireless(wirelessText);
      const interfaces = await mapLimit(Array.from(counters.entries()), 4, async ([name, value]): Promise<NetworkInterface> => {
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
        const rate = previous && previous.index === index ? calculateNetworkRate(previous.counters, value, now - previous.time)
          : { rx: null, tx: null };
        this.previous.set(name, { counters: value, index, time: now });
        const rawSpeed = speedText === null ? NaN : Number(speedText.trim());
        const speedMbps = Number.isFinite(rawSpeed) && rawSpeed > 0 && rawSpeed < 10_000_000 ? rawSpeed : null;
        const radio = wireless.get(name);
        const oldCapability = this.capabilityCache.get(name);
        const sameInterface = oldCapability?.index === index;
        const capability: NetworkCapabilityCache = {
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
      for (const name of Array.from(this.previous.keys())) if (!counters.has(name)) {
        this.previous.delete(name); this.physicalCache.delete(name); this.capabilityCache.delete(name);
      }
      interfaces.sort((a, b) => a.name.localeCompare(b.name));
      return aggregateNetwork(interfaces, selectNetworkInterfaces(interfaces, parseDefaultRoutes(ipv4, ipv6), selection));
    }
  }
}
