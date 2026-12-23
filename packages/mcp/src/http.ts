import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { ApiClient } from "./api-client.js";
import { logRequestError } from "./log.js";
import { cachedReady } from "./ready.js";
import { createServer, type ServerOptions } from "./server.js";

export interface HttpOptions extends ServerOptions {
  host: string;
  port: number;
  /** When set, `POST /mcp` requires `Authorization: Bearer <token>`. */
  token?: string;
}

export interface RunningHttpServer {
  server: Server;
  /** The port actually bound (useful with port 0). */
  port: number;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 1_000_000;

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}): void {
  json(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

function authorized(req: IncomingMessage, token: string): boolean {
  const given = Buffer.from(req.headers.authorization ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new RangeError("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** Stateless MCP over Streamable HTTP: every POST /mcp gets a fresh server and transport. */
export async function startHttpServer(api: ApiClient, opts: HttpOptions): Promise<RunningHttpServer> {
  const ready = cachedReady(() => api.ping());
  const server = createHttpServer(async (req, res) => {
    const startedAt = Date.now();
    let body: unknown;
    try {
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/healthz") {
        if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "Method not allowed" }, { Allow: "GET, HEAD" });
        return json(res, 200, { ok: true });
      }
      if (path === "/readyz") {
        if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "Method not allowed" }, { Allow: "GET, HEAD" });
        const r = await ready();
        return json(res, r.ready ? 200 : 503, r);
      }
      if (path !== "/mcp") return json(res, 404, { error: "Not found" });
      if (opts.token && !authorized(req, opts.token)) {
        return rpcError(res, 401, -32001, "Missing or invalid bearer token.", { "WWW-Authenticate": "Bearer" });
      }
      if (req.method !== "POST") {
        return rpcError(res, 405, -32000, "Method not allowed: this server is stateless, use POST.", { Allow: "POST" });
      }
      try {
        body = await readBody(req);
      } catch (err) {
        if (err instanceof RangeError) return rpcError(res, 413, -32000, "Request body too large.");
        return rpcError(res, 400, -32700, "Parse error: body must be JSON.");
      }
      const mcp = createServer(api, { readOnly: opts.readOnly });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      logRequestError({ status: 500, durationMs: Date.now() - startedAt, err, body });
      if (!res.headersSent) rpcError(res, 500, -32603, "Internal server error.");
      else res.end();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.host, () => resolve());
  });

  return {
    server,
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  };
}
