import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiClient } from "../src/api-client.js";
import { startHttpServer } from "../src/http.js";
import { errorMeta, rpcMeta } from "../src/log.js";

const COORDS = "41.1839,-8.5381";
const ARGS = { from: COORDS, to: "41.1495,-8.6108" };

let lines: string[];
beforeEach(() => {
  lines = [];
  const grab = (...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) + String((a as Error)?.stack ?? ""))).join(" "));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
  vi.spyOn(process.stdout, "write").mockImplementation((s) => (grab(String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s) => (grab(String(s)), true));
});
afterEach(() => vi.restoreAllMocks());

const echoes = (s: string) => /41\.18|8\.53|41\.14|8\.61|from|latitude/.test(s);
const callBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "plan_trip", arguments: ARGS } });

async function withServer<T>(api: ApiClient, fn: (url: string) => Promise<T>): Promise<T> {
  const s = await startHttpServer(api, { host: "127.0.0.1", port: 0 });
  try {
    return await fn(`http://127.0.0.1:${s.port}/mcp`);
  } finally {
    await s.close();
  }
}

describe("HTTP transport logs metadata only", () => {
  it("logs nothing when a tool call succeeds", async () => {
    const get = vi.fn(async () => ({ ok: true }));
    await withServer({ get } as unknown as ApiClient, async (url) => {
      const client = new Client({ name: "test", version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
      await client.callTool({ name: "plan_trip", arguments: ARGS });
      await client.close();
    });
    expect(get).toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it("logs nothing when the API call fails (the error goes to the caller, not the log)", async () => {
    const get = vi.fn(async () => {
      throw new Error(`upstream said no for ${COORDS}`);
    });
    await withServer({ get } as unknown as ApiClient, async (url) => {
      const client = new Client({ name: "test", version: "0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
      const res = await client.callTool({ name: "plan_trip", arguments: ARGS });
      expect(res.isError).toBe(true);
      await client.close();
    });
    expect(lines.join("\n")).not.toMatch(/41\.18|8\.53/);
  });

  it("logs the tool name, error name and code, status and duration when handling throws, never the arguments", async () => {
    vi.spyOn(StreamableHTTPServerTransport.prototype, "handleRequest").mockRejectedValue(
      Object.assign(new Error(`bad request near ${COORDS}`), { code: "ERR_BROKEN" }),
    );
    const res = await withServer({ get: vi.fn() } as unknown as ApiClient, (url) =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: callBody }),
    );
    expect(res.status).toBe(500);
    expect(lines).toHaveLength(1);
    expect(echoes(lines[0]!)).toBe(false);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({ method: "tools/call", tool: "plan_trip", status: 500, error: { name: "Error", code: "ERR_BROKEN" } });
    expect(typeof entry.durationMs).toBe("number");
    expect(Object.keys(entry).sort()).toEqual(["durationMs", "error", "level", "method", "msg", "status", "tool"]);
  });
});

describe("log helpers", () => {
  it("rpcMeta never returns arguments and drops odd names", () => {
    expect(rpcMeta(JSON.parse(callBody))).toEqual({ method: "tools/call", tool: "plan_trip" });
    expect(rpcMeta({ method: "tools/call", params: { name: `${COORDS} ok` } })).toEqual({ method: "tools/call" });
    expect(rpcMeta(COORDS)).toEqual({});
  });
  it("errorMeta keeps only identifier-like name and code", () => {
    expect(errorMeta({ name: "TypeError", code: "ECONNRESET", message: COORDS })).toEqual({ name: "TypeError", code: "ECONNRESET" });
    expect(errorMeta({ name: `x ${COORDS}`, code: 41.1839 })).toEqual({ name: "Error" });
  });
});
