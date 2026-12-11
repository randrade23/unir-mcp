/**
 * Logging policy: a log line carries metadata only (error name and code, tool or RPC method name, status, duration).
 * Never tool arguments, request bodies, query strings or error messages: tool arguments include user coordinates and
 * place names, and error messages can echo them.
 */

const TOKEN = /^[A-Za-z0-9_.:/-]{1,64}$/;

const token = (v: unknown): string | undefined => (typeof v === "string" && TOKEN.test(v) ? v : undefined);

/** Name and code of an error, and nothing else. */
export function errorMeta(err: unknown): { name: string; code?: string } {
  const e = err as { name?: unknown; code?: unknown } | null | undefined;
  const code = token(e?.code);
  return { name: token(e?.name) ?? "Error", ...(code ? { code } : {}) };
}

/** The JSON-RPC method and (for `tools/call`) tool name of a request body, without touching its arguments. */
export function rpcMeta(body: unknown): { method?: string; tool?: string } {
  const first = (Array.isArray(body) ? body[0] : body) as { method?: unknown; params?: { name?: unknown } } | null | undefined;
  const method = token(first?.method);
  const tool = method === "tools/call" ? token(first?.params?.name) : undefined;
  return { ...(method ? { method } : {}), ...(tool ? { tool } : {}) };
}

export interface RequestLog {
  status: number;
  durationMs: number;
  err: unknown;
  body?: unknown;
}

export function logRequestError({ err, body, ...rest }: RequestLog): void {
  console.error(JSON.stringify({ level: "error", msg: "mcp request failed", ...rpcMeta(body), ...rest, error: errorMeta(err) }));
}
