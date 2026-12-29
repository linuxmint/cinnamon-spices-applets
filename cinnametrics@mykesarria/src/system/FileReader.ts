// All GObject access is isolated here; the core/providers use SystemReader.
namespace CinnaMetrics {
  const Gio = imports.gi.Gio;
  const GLib = imports.gi.GLib;
  const ByteArray = imports.byteArray;
  const MainloopIO = imports.mainloop;
  /** 2.5 s of a responsive main loop. */
  const DEADLINE_TICK_MS = 500, DEADLINE_TICKS = 5;

  interface ReaderJob {
    started: boolean;
    cancelled: boolean;
    run(): void;
  }

  /** Kernel text can carry raw bytes (a mount or volume named in Latin-1). The
   * strict decoder rejects the whole file; replace only what is not UTF-8. */
  function decodeText(bytes: any): string {
    try { return ByteArray.toString(bytes); }
    catch (_) { return new TextDecoder().decode(bytes); }
  }

  /**
   * GIO reader with bounded concurrency and lossless backpressure.
   *
   * The old implementation rejected requests when 24 operations were already
   * pending. On sensor-heavy systems this could create false N/D readings. The
   * queue below limits active kernel/GIO work while keeping additional reads
   * queued. Timed-out keys are quarantined briefly so a misbehaving driver
   * cannot monopolize the queue.
   */
  export class FileReader implements SystemReader {
    private disposed = false;
    private readonly pending = new Map<string, Promise<unknown>>();
    private readonly cancelers = new Set<() => void>();
    private readonly backoff = new Map<string, number>();
    private readonly queue: ReaderJob[] = [];
    private activeWorkers = 0;
    private readonly maxWorkers = 12;

    private drain(): void {
      if (this.disposed) return;
      while (this.activeWorkers < this.maxWorkers && this.queue.length) {
        const job = this.queue.shift()!;
        if (job.cancelled) continue;
        job.started = true;
        this.activeWorkers++;
        job.run();
      }
    }

    private request<T>(key: string, fallback: T,
      launch: (cancellable: any, complete: (value: T) => void, onCancel: (hook: () => void) => void) => void): Promise<T> {
      const now = this.monotonicSeconds();
      const blockedUntil = this.backoff.get(key) ?? 0;
      if (blockedUntil > now || this.disposed) return Promise.resolve(fallback);
      if (blockedUntil && blockedUntil <= now) this.backoff.delete(key);

      const existing = this.pending.get(key);
      if (existing) return existing as Promise<T>;

      let resolvePromise!: (value: T) => void;
      const promise = new Promise<T>(resolve => { resolvePromise = resolve; });
      this.pending.set(key, promise);

      const cancellable = new Gio.Cancellable();
      let settled = false;
      let workerReleased = false;
      let timeout: number | null = null;
      let cancelHook: (() => void) | null = null;
      let job!: ReaderJob;

      const releaseWorker = (): void => {
        if (!job.started || workerReleased) return;
        workerReleased = true;
        this.activeWorkers = Math.max(0, this.activeWorkers - 1);
        this.drain();
      };
      const settle = (value: T): void => {
        if (settled) return;
        settled = true;
        this.pending.delete(key);
        if (timeout !== null) { MainloopIO.source_remove(timeout); timeout = null; }
        this.cancelers.delete(cancel);
        cancelHook = null;
        resolvePromise(value);
        releaseWorker();
      };
      const cancel = (): void => {
        if (settled) return;
        job.cancelled = true;
        if (job.started) {
          try { cancelHook?.(); } catch (_) { /* best effort */ }
          try { cancellable.cancel(); } catch (_) { /* best effort */ }
        }
        settle(fallback);
      };
      const complete = (value: T): void => settle(value);

      job = {
        started: false,
        cancelled: false,
        run: () => {
          if (this.disposed || job.cancelled) { settle(fallback); return; }
          // Deadline in main-loop ticks, not in elapsed time. When Cinnamon itself
          // freezes (theme change, resume), a finished read is still waiting to be
          // delivered; an elapsed deadline would run first and quarantine the file.
          let ticks = DEADLINE_TICKS;
          timeout = MainloopIO.timeout_add(DEADLINE_TICK_MS, () => {
            if (--ticks > 0) return GLib.SOURCE_CONTINUE;
            timeout = null;
            this.backoff.set(key, this.monotonicSeconds() + 60);
            try { cancelHook?.(); } catch (_) { /* best effort */ }
            try { cancellable.cancel(); } catch (_) { /* best effort */ }
            // Release the worker immediately. A cancelled kernel callback may
            // arrive later; settle() is idempotent and the key is quarantined.
            settle(fallback);
            return GLib.SOURCE_REMOVE;
          });
          try { launch(cancellable, complete, hook => { cancelHook = hook; }); } catch (_) { complete(fallback); }
        }
      };

      this.cancelers.add(cancel);
      this.queue.push(job);
      this.drain();
      return promise;
    }

    readText(path: string): Promise<string | null> {
      return this.request(`read:${path}`, null as string | null, (cancellable, complete) => {
        Gio.File.new_for_path(path).load_contents_async(cancellable, (file: any, result: any) => {
          try {
            const [ok, bytes] = file.load_contents_finish(result);
            complete(ok ? decodeText(bytes) : null);
          } catch (_) { complete(null); }
        });
      });
    }
    readLink(path: string): Promise<string | null> {
      return this.request(`link:${path}`, null as string | null, (cancellable, complete) => {
        Gio.File.new_for_path(path).query_info_async("standard::is-symlink,standard::symlink-target", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
          GLib.PRIORITY_DEFAULT, cancellable, (file: any, result: any) => {
            try {
              const info = file.query_info_finish(result);
              if (!info.get_is_symlink() || !info.has_attribute("standard::symlink-target")) { complete(null); return; }
              const target = info.get_symlink_target();
              complete(target ? GLib.canonicalize_filename(target, GLib.path_get_dirname(path)) : null);
            } catch (_) { complete(null); }
          });
      });
    }
    queryFilesystem(path: string): Promise<FilesystemInfo | null> {
      return this.request(`filesystem:${path}`, null as FilesystemInfo | null, (cancellable, complete) => {
        const file = Gio.File.new_for_path(path);
        file.query_filesystem_info_async("filesystem::size,filesystem::free,filesystem::used", GLib.PRIORITY_DEFAULT, cancellable,
          (source: any, result: any) => {
            try {
              const info = source.query_filesystem_info_finish(result);
              const total = Number(info.get_attribute_uint64("filesystem::size"));
              const free = Number(info.get_attribute_uint64("filesystem::free"));
              const used = info.has_attribute("filesystem::used") ? Number(info.get_attribute_uint64("filesystem::used")) : NaN;
              complete(Number.isFinite(total) && Number.isFinite(free) && total >= 0 && free >= 0
                ? { totalBytes: total, freeBytes: Math.min(total, free),
                  ...(Number.isFinite(used) && used >= 0 && used <= total ? { usedBytes: used } : {}) } : null);
            } catch (_) { complete(null); }
          });
      });
    }
    listFileNames(path: string): Promise<readonly string[]> {
      return this.request(`list:${path}`, [] as readonly string[], (cancellable, complete) => {
        Gio.File.new_for_path(path).enumerate_children_async("standard::name", Gio.FileQueryInfoFlags.NONE,
          GLib.PRIORITY_DEFAULT, cancellable, (file: any, result: any) => {
            let enumerator: any;
            try { enumerator = file.enumerate_children_finish(result); } catch (_) { complete([]); return; }
            const names: string[] = [];
            const finish = (success: boolean): void => {
              try { enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (source: any, res: any) => {
                try { source.close_finish(res); } catch (_) { /* best effort */ }
              }); } catch (_) { /* already closed */ }
              complete(success ? names.sort() : []);
            };
            const next = (): void => {
              try {
                enumerator.next_files_async(64, GLib.PRIORITY_DEFAULT, cancellable, (source: any, res: any) => {
                  try {
                    const batch = source.next_files_finish(res);
                    if (!batch || batch.length === 0) { finish(true); return; }
                    for (const info of batch) names.push(info.get_name());
                    next();
                  } catch (_) { finish(false); }
                });
              } catch (_) { finish(false); }
            };
            next();
          });
      });
    }

    runCommand(argv: readonly string[]): Promise<string | null> {
      if (!argv.length || this.disposed) return Promise.resolve(null);
      const key = `cmd:${argv.join("\u0000")}`;
      return this.request(key, null as string | null, (cancellable, complete, onCancel) => {
        try {
          // Gio searches PATH itself; no separate synchronous lookup is needed.
          const proc = Gio.Subprocess.new([...argv],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
          // Cancelling communicate/wait does not guarantee process termination.
          // force_exit() prevents a wedged nvidia-smi/helper surviving timeout,
          // applet removal or Cinnamon shutdown. It is idempotently guarded by
          // the request lifecycle, so normal completion never kills the process.
          onCancel(() => { try { proc.force_exit(); } catch (_) { /* already exited */ } });
          proc.communicate_utf8_async(null, cancellable, (source: any, result: any) => {
            try {
              const [ok, stdout] = source.communicate_utf8_finish(result);
              complete(ok && source.get_successful() ? String(stdout ?? "") : null);
            } catch (_) { complete(null); }
          });
        } catch (_) {
          // Optional helpers such as nvidia-smi are absent on most systems:
          // wait long before trying to start them again.
          this.backoff.set(key, this.monotonicSeconds() + 3600);
          complete(null);
        }
      });
    }
    monotonicSeconds(): number { return GLib.get_monotonic_time() / 1_000_000; }
    dispose(): void {
      if (this.disposed) return;
      this.disposed = true;
      for (const cancel of Array.from(this.cancelers)) cancel();
      this.queue.length = 0;
      this.backoff.clear();
      this.pending.clear();
    }
  }
}
