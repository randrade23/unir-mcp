/**
 * Logging policy: a log line carries metadata only (error name and code, route pattern, status, duration).
 * Never request arguments (query string, body, path parameters) and never error messages: tool arguments include
 * user coordinates and place names, and upstream or validation messages can echo them.
 */

const TOKEN = /^[A-Za-z0-9_.:-]{1,64}$/;

/** A short identifier-like string, or undefined: anything else (free text, URLs, numbers) is dropped. */
const token = (v: unknown): string | undefined => (typeof v === "string" && TOKEN.test(v) ? v : undefined);

/** Name and code of an error, and nothing else. */
export function errorMeta(err: unknown): { name: string; code?: string } {
  const e = err as { name?: unknown; code?: unknown } | null | undefined;
  const code = token(e?.code);
  return { name: token(e?.name) ?? "Error", ...(code ? { code } : {}) };
}

export interface RequestLog {
  /** Route pattern ("/stations/near"), never the concrete URL. */
  route: string;
  method: string;
  status: number;
  durationMs: number;
  err: unknown;
}

export function logRequestError(entry: RequestLog): void {
  const { err, ...rest } = entry;
  console.error(JSON.stringify({ level: "error", msg: "request failed", ...rest, error: errorMeta(err) }));
}
