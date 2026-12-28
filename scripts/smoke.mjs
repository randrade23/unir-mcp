#!/usr/bin/env node
// Smoke test for a running unir-mcp HTTP server: lists the tools and checks them. Never calls a tool.
// Usage: node scripts/smoke.mjs <mcp-url> [bearer-token]   (token may also come from MCP_HTTP_TOKEN)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const EXPECTED = [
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

const url = process.argv[2];
const token = process.argv[3] ?? process.env.MCP_HTTP_TOKEN;
if (!url) {
  console.error("usage: node scripts/smoke.mjs <mcp-url> [bearer-token]");
  process.exit(2);
}

const client = new Client({ name: "unir-mcp-smoke", version: "0.0.0" });
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : undefined),
  );
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  const want = [...EXPECTED].sort();
  const missing = want.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !want.includes(n));
  if (missing.length || extra.length || names.length !== want.length) {
    console.error(`smoke: FAIL, tools differ. missing: [${missing}] unexpected: [${extra}]`);
    process.exitCode = 1;
  } else {
    console.log(`smoke: OK, ${names.length} tools: ${names.join(", ")}`);
  }
} catch (err) {
  console.error(`smoke: FAIL, ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
