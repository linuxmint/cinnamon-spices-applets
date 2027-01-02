namespace CinnaMetrics {
  export class MemoryProvider {
    constructor(private readonly reader: SystemReader) {}
    async sample(): Promise<MemoryMetrics | null> {
      const text = await this.reader.readText("/proc/meminfo");
      return text === null ? null : parseMemInfo(text);
    }
  }
}
