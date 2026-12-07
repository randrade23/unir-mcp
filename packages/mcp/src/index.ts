#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ApiClient } from "./api-client.js";
import { createServer } from "./server.js";

const api = new ApiClient(process.env.UNIR_API_URL ?? "http://127.0.0.1:8788", process.env.UNIR_API_TOKEN || undefined);
const server = createServer(api);

await server.connect(new StdioServerTransport());
console.error("unir-mcp: MCP server running on stdio");
