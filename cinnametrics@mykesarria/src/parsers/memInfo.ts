namespace CinnaMetrics {
  export function parseMemInfo(text: string): MemoryMetrics | null {
    const values = new Map<string, number>();
    for (const line of text.split("\n")) {
      const match = /^(\w+):\s+(\d+)\s+kB\s*$/.exec(line);
      if (!match) continue;
      const value = integer(match[2]);
      if (value !== null && Number.isSafeInteger(value * 1024)) values.set(match[1], value * 1024);
    }
    const totalBytes = values.get("MemTotal") ?? 0;
    if (totalBytes <= 0) return null;
    const estimatedAvailable = !values.has("MemAvailable");
    if (estimatedAvailable && !values.has("MemFree")) return null;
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
}
