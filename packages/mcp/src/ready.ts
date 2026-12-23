/**
 * Readiness of the MCP server: its own API container answers. Not the third-party upstream behind that API
 * (CP's site, the TML hub): the API's /healthz is local and never touches it, so an upstream outage never
 * makes this fail and never makes a container restart.
 */
export interface Readiness {
  ready: boolean;
  error?: string;
}

/**
 * Wraps `probe` (resolves when the API is up, rejects when not): a success is reused for `okMs`, a failure for
 * `failMs`, and concurrent callers share one probe, so health checks can't hammer the API.
 */
export function cachedReady(probe: () => Promise<void>, opts: { okMs?: number; failMs?: number; now?: () => number } = {}): () => Promise<Readiness> {
  const { okMs = 5_000, failMs = 2_000, now = Date.now } = opts;
  let last: { at: number; result: Readiness } | undefined;
  let inFlight: Promise<Readiness> | undefined;
  return () => {
    if (last && now() - last.at < (last.result.ready ? okMs : failMs)) return Promise.resolve(last.result);
    inFlight ??= probe().then(
      () => ({ ready: true }),
      () => ({ ready: false, error: "API unreachable" }),
    ).then((result) => {
      last = { at: now(), result };
      inFlight = undefined;
      return result;
    });
    return inFlight;
  };
}
