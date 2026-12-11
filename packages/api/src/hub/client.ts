import type { HubEnvelope } from "./types.js";

export const DEFAULT_HUB_URL = "https://go.tmlmobilidade.pt/hub/api/v1";
/** Transportes Metropolitanos do Porto: the organization that publishes UNIR. */
export const DEFAULT_HUB_ORG = "53JAZ";

/** Error returned by (or while reaching) the TML hub. */
export class HubApiError extends Error {
  constructor(
    readonly httpStatus: number,
    message: string,
    readonly path: string,
  ) {
    super(message);
    this.name = "HubApiError";
  }
}

export interface HubClientOptions {
  baseUrl?: string;
  organizationId?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const USER_AGENT = "unir-mcp/0.1";

/** Thin client for the TML hub. Unwraps the `{data, error, …}` envelope. */
export class HubClient {
  readonly baseUrl: string;
  readonly organizationId: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: HubClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_HUB_URL).replace(/\/$/, "");
    this.organizationId = opts.organizationId ?? DEFAULT_HUB_ORG;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  /** GET an organization-scoped path, e.g. `org("/network/lines")`. Path segments must already be encoded. */
  org<T>(path: string): Promise<T> {
    return this.get<T>(`/${encodeURIComponent(this.organizationId)}${path}`);
  }

  /** GET an absolute URL the hub handed out (e.g. a pre-signed GTFS download). */
  async binaryUrl(url: string, timeoutMs = 120_000): Promise<Uint8Array> {
    const res = await this.fetchImpl(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new HubApiError(502, `GTFS download failed: HTTP ${res.status}`, new URL(url).pathname);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** GET a global path (not organization-scoped), e.g. `/motis/geocode?…`. */
  async get<T>(path: string): Promise<T> {
    const url = this.baseUrl + path;
    // Errors name the route only: the query string can carry a user's coordinates or place name.
    const route = path.split("?")[0]!;
    const res = await this.fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // The hub's proxy replaces every 404 (unknown route *and* missing resource) with an HTML page,
      // so a 404 keeps its status; any other non-JSON answer is an upstream failure.
      throw new HubApiError(res.status === 404 ? 404 : 502, `TML hub returned non-JSON (HTTP ${res.status}) for ${route}`, route);
    }
    const env = body as Partial<HubEnvelope<T>>;
    if (!res.ok || (env.error !== null && env.error !== undefined)) {
      const msg = typeof env.error === "string" ? env.error : env.error ? JSON.stringify(env.error) : `HTTP ${res.status}`;
      throw new HubApiError(res.ok ? Number(env.status_code) || 502 : res.status, `TML hub: ${msg} (${route})`, route);
    }
    if (!("data" in env)) throw new HubApiError(502, `TML hub response without data (${route})`, route);
    return env.data as T;
  }
}

/** Encodes one path segment. Hub IDs contain `[`, `]` and `:`. */
export const seg = (s: string): string => encodeURIComponent(s);
