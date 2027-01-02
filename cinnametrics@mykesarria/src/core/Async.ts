namespace CinnaMetrics {
  /** Below 30 s, the longest gap over which rates are still computed. */
  export const BACKGROUND_REFRESH_SECONDS = 25;
  /** Bound concurrent sensor work; no shell processes or unbounded Promise.all fan-out. */
  export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const result: R[] = new Array(items.length);
    let index = 0;
    async function worker(): Promise<void> {
      while (index < items.length) {
        const current = index++;
        result[current] = await fn(items[current]);
      }
    }
    await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, limit)) }, worker));
    return result;
  }
  /** A wait short enough to know when, in between, the kernel answered. */
  const COUNTER_WAIT_SECONDS = 0.1;
  /**
   * Reads a running total together with the moment it was read, which every rate is
   * divided by. The kernel answers somewhere between asking and receiving; when
   * Cinnamon freezes in between, that moment is off by seconds, so read it again.
   */
  export async function readCounter(reader: SystemReader, path: string): Promise<{ readonly text: string | null; readonly time: number }> {
    for (let attempt = 1; ; attempt++) {
      const asked = reader.monotonicSeconds();
      const text = await reader.readText(path);
      const received = reader.monotonicSeconds();
      if (text === null || received - asked <= COUNTER_WAIT_SECONDS || attempt === 3) return { text, time: (asked + received) / 2 };
    }
  }
  export function safeText(text: string, fallback = ""): string {
    return text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) || fallback;
  }
  export function integer(text: string | null): number | null {
    if (text === null || !/^[+-]?\d+$/.test(text.trim())) return null;
    const value = Number(text.trim());
    return Number.isSafeInteger(value) ? value : null;
  }
}
