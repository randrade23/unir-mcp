/**
 * A cached async value with a TTL. Concurrent callers share one in-flight load.
 * A failed load is not cached; if a previous value exists it is served stale instead, unless `serveStale` is false
 * (realtime data, where an old value is worse than none).
 */
export class Cached<T> {
  private value?: { at: number; data: T };
  private inflight?: Promise<T>;

  constructor(
    private readonly load: () => Promise<T>,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
    private readonly serveStale = true,
  ) {}

  async get(): Promise<T> {
    if (this.value && this.now() - this.value.at < this.ttlMs) return this.value.data;
    if (!this.inflight) {
      this.inflight = this.load()
        .then((data) => {
          this.value = { at: this.now(), data };
          return data;
        })
        .catch((err: unknown) => {
          if (this.value && this.serveStale) return this.value.data;
          throw err;
        })
        .finally(() => {
          this.inflight = undefined;
        });
    }
    return this.inflight;
  }
}

/** A keyed set of `Cached` values (e.g. one per pattern id). */
export class CachedMap<T> {
  private readonly entries = new Map<string, Cached<T>>();

  constructor(
    private readonly load: (key: string) => Promise<T>,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): Promise<T> {
    let e = this.entries.get(key);
    if (!e) {
      e = new Cached(() => this.load(key), this.ttlMs, this.now);
      this.entries.set(key, e);
    }
    return e.get();
  }
}
