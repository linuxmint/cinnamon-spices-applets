namespace CinnaMetrics {
  const DEFER_RETRY_MS = 165;
  /** Compositor animations last well under a second; a flag held longer is stuck. */
  const MAX_DEFER_MS = 3000;
  /** Usage and rates are differences: over a fraction of a second they are mostly
   * noise. Never measure a shorter window than the shortest selectable interval. */
  const MIN_WINDOW_MS = 1000;
  /** Exactly one sample in flight. UI interactions never trigger sampling. */
  export class SamplingLoop<T> {
    private timer: number | null = null;
    private stopped = true;
    private inFlight = false;
    private generation = 0;
    private interval = 1000;
    private startedAt = -Infinity;
    private followupMs: number | null = null;
    private deferredSince: number | null = null;
    constructor(private readonly host: TimerHost, private readonly sample: () => Promise<T>,
      private readonly consume: (value: T) => void, private readonly fail: (error: unknown) => void,
      private readonly shouldDefer: () => boolean = () => false) {}
    /** An optional one-shot startup follow-up establishes delta-based
     * metrics quickly without changing the steady-state refresh interval. */
    start(seconds = 1, startupFollowupMs = 0): void {
      if (!this.stopped) return;
      this.interval = this.normalize(seconds);
      this.followupMs = Number.isFinite(startupFollowupMs) && startupFollowupMs > 0
        ? Math.max(100, Math.min(1000, Math.round(startupFollowupMs))) : null;
      this.stopped = false;
      void this.tick();
    }
    setInterval(seconds: number): void {
      this.interval = this.normalize(seconds);
      if (this.stopped || this.inFlight) return;
      if (this.timer !== null) {
        this.host.cancel(this.timer);
        this.timer = null;
      }
      this.schedule(this.interval, () => { void this.tick(); });
    }
    /** Brings the next sample forward (popup opened, source changed). It never
     * adds one: a sample already in flight is followed by the early one. */
    sampleSoon(delayMs = 100): void {
      if (this.stopped) return;
      const delay = Math.max(delayMs, this.startedAt + MIN_WINDOW_MS - this.host.now());
      if (this.inFlight || this.timer === null) { this.followupMs = delay; return; }
      this.host.cancel(this.timer);
      this.timer = null;
      this.schedule(delay, () => { void this.tick(); });
    }
    stop(): void {
      this.stopped = true;
      this.generation++;
      this.inFlight = false;
      if (this.timer !== null) {
        this.host.cancel(this.timer);
        this.timer = null;
      }
    }
    private mustDefer(): boolean {
      if (!this.shouldDefer()) { this.deferredSince = null; return false; }
      const now = this.host.now();
      if (this.deferredSince === null) this.deferredSince = now;
      return now - this.deferredSince < MAX_DEFER_MS;
    }
    private normalize(seconds: number): number { return 1000 * Math.min(10, Math.max(1, Number.isFinite(seconds) ? seconds : 1)); }
    private schedule(delay: number, callback: () => void): void {
      this.timer = this.host.schedule(delay, () => {
        this.timer = null;
        callback();
      });
    }
    private async tick(): Promise<void> {
      if (this.stopped || this.inFlight) return;
      if (this.mustDefer()) {
        this.schedule(DEFER_RETRY_MS, () => { void this.tick(); });
        return;
      }
      const generation = this.generation;
      this.inFlight = true;
      const start = this.startedAt = this.host.now();
      let result: { value: T } | { error: unknown };
      try {
        result = { value: await this.sample() };
      } catch (error) {
        result = { error };
      }
      if (generation !== this.generation || this.stopped) return;
      this.finish(result, start);
    }
    private finish(result: { value: T } | { error: unknown }, start: number): void {
      if (this.stopped) return;
      if (this.mustDefer()) {
        const generation = this.generation;
        this.schedule(DEFER_RETRY_MS, () => {
          if (generation === this.generation && !this.stopped) this.finish(result, start);
        });
        return;
      }
      try {
        if (this.stopped) return;
        if ("error" in result) this.fail(result.error);
        else {
          try { this.consume(result.value); }
          catch (error) { this.fail(error); }
        }
      } finally {
        this.inFlight = false;
        if (!this.stopped) {
          const followup = this.followupMs;
          this.followupMs = null;
          const duration = Math.max(0, this.host.now() - start);
          // Keep a stable cadence when sampling is fast, but never try to catch up
          // aggressively after an overrun. A slow driver should reduce refresh
          // frequency rather than push Cinnamon into a near-continuous loop.
          const steadyDelay = duration >= this.interval ? this.interval : Math.max(100, this.interval - duration);
          const delay = followup ?? steadyDelay;
          this.schedule(delay, () => { void this.tick(); });
        }
      }
    }
  }
}
