import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { type ApiClient } from "../src/api-client.js";
import { type RunningHttpServer, startHttpServer } from "../src/http.js";
import { createServer } from "../src/server.js";

const TOOLS = [
  "find_stops",
  "find_lines",
  "get_line",
  "get_departures",
  "get_line_schedule",
  "get_trip",
  "get_vehicles",
  "plan_trip",
  "plan_trips",
  "get_alerts",
  "list_line_colors",
];

const calls: string[] = [];
const api = {
  get: async (path: string) => {
    calls.push(path);
    return { ok: true };
  },
} as unknown as ApiClient;

const running: RunningHttpServer[] = [];
const clients: Client[] = [];

async function start(opts: { token?: string; readOnly?: boolean } = {}) {
  const s = await startHttpServer(api, { host: "127.0.0.1", port: 0, ...opts });
  running.push(s);
  return `http://127.0.0.1:${s.port}`;
}

async function connect(url: string, token?: string) {
  const client = new Client({ name: "test", version: "0" });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : undefined),
  );
  return client;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
  await Promise.all(running.splice(0).map((s) => s.close()));
  calls.length = 0;
});

describe("HTTP transport", () => {
  it("serves /healthz without auth", async () => {
    const base = await start({ token: "secret" });
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("initializes and lists all the tools, each annotated read-only", async () => {
    const client = await connect(`${await start()}/mcp`);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("serves /readyz without auth: 200 while the API answers, 503 when it does not", async () => {
    for (const [up, status] of [[true, 200], [false, 503]] as const) {
      const fake = { ping: async () => { if (!up) throw new Error("ECONNREFUSED"); } } as unknown as ApiClient;
      const s = await startHttpServer(fake, { host: "127.0.0.1", port: 0, token: "secret" });
      running.push(s);
      const res = await fetch(`http://127.0.0.1:${s.port}/readyz`);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual(up ? { ready: true } : { ready: false, error: "API unreachable" });
      expect((await fetch(`http://127.0.0.1:${s.port}/healthz`)).status).toBe(200);
    }
  });

  it("calls a tool through the mocked API client", async () => {
    const client = await connect(`${await start()}/mcp`);
    const res = await client.callTool({ name: "find_lines", arguments: { query: "5001" } });
    expect(res.isError).toBeFalsy();
    expect(calls).toEqual(["/lines"]);
  });

  it("rejects GET and DELETE on /mcp (stateless) and unknown paths", async () => {
    const base = await start();
    for (const method of ["GET", "DELETE"]) {
      const res = await fetch(`${base}/mcp`, { method });
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
    expect((await fetch(`${base}/nope`)).status).toBe(404);
    const bad = await fetch(`${base}/mcp`, { method: "POST", body: "{", headers: { "content-type": "application/json" } });
    expect(bad.status).toBe(400);
  });

  it("enforces the bearer token on /mcp when set", async () => {
    const base = await start({ token: "secret" });
    const init = { method: "POST", body: "{}", headers: { "content-type": "application/json" } };
    expect((await fetch(`${base}/mcp`, init)).status).toBe(401);
    expect((await fetch(`${base}/mcp`, { ...init, headers: { ...init.headers, authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await fetch(`${base}/mcp`, { method: "GET" })).status).toBe(401);
    const client = await connect(`${base}/mcp`, "secret");
    expect((await client.listTools()).tools).toHaveLength(TOOLS.length);
  });
});

describe("read-only flag", () => {
  it("keeps every current tool, since all are read-only", async () => {
    const client = await connect(`${await start({ readOnly: true })}/mcp`);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
  });

  it("skips tools outside the read-only set, and only in read-only mode", async () => {
    const only = new Set(["find_stops", "get_alerts"]);
    const names = (s: unknown) => Object.keys((s as { _registeredTools: Record<string, unknown> })._registeredTools).sort();
    expect(names(createServer(api, { readOnly: true, readOnlyTools: only }))).toEqual(["find_stops", "get_alerts"]);
    expect(names(createServer(api, { readOnlyTools: only }))).toEqual([...TOOLS].sort());
  });
});

describe("stdio entry", () => {
  it("is still the default transport", async () => {
    const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const client = new Client({ name: "test", version: "0" });
    clients.push(client);
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", entry], env: { PATH: process.env.PATH ?? "" } }),
    );
    expect((await client.listTools()).tools).toHaveLength(TOOLS.length);
  });

  it("rejects an unknown MCP_TRANSPORT", async () => {
    const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const code = await new Promise<number | null>((resolve) => {
      const p = spawn(process.execPath, ["--import", "tsx", entry], { env: { PATH: process.env.PATH ?? "", MCP_TRANSPORT: "ws" }, stdio: "ignore" });
      p.on("exit", resolve);
    });
    expect(code).toBe(1);
  });
});
