import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const packageName = "@randrade23/unir-mcp";
const commandName = "unir-mcp";
const temp = await mkdtemp(join(tmpdir(), commandName + "-"));
const env = { ...process.env, MCP_TRANSPORT: "stdio", UNIR_API_URL: "", MCP_READONLY: "1" };

async function check(clientEnv, checkTool) {
  const client = new Client({ name: "npm-smoke", version: "1.0.0" });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [join(temp, "node_modules", ".bin", commandName)],
      cwd: temp,
      env: { ...env, ...clientEnv },
    }), { timeout: 10_000 });
    const { tools } = await client.listTools();
    assert(tools.some(({ name }) => name === "find_stops"));
    if (checkTool) await checkTool(client);
  } finally {
    await client.close();
  }
}

try {
  const [pack] = JSON.parse(execFileSync("npm", [
    "pack", "--json", "--pack-destination", temp, resolve("npm"),
  ], { encoding: "utf8" }));
  assert.equal(pack.name, packageName);
  assert.deepEqual(pack.files.map(({ path }) => path).sort(), ["LICENSE", "README.md", "dist/index.js", "package.json"]);
  execFileSync("npm", ["install", "--no-audit", "--no-fund", join(temp, pack.filename)], { cwd: temp, stdio: "inherit" });

  async function findPlaces(client) {
    const result = await client.callTool({ name: "find_stops", arguments: { query: "Gaia" } });
    assert.equal(result.isError ?? false, false, JSON.stringify(result));
    const data = JSON.parse(result.content[0].text);
    assert(data.stops?.some((place) => /Gaia/i.test(place.name)), JSON.stringify(data));
  }
  await check({}, process.argv.includes("--live") ? findPlaces : undefined);

  const fixture = createServer((req, res) => {
    if (req.url?.startsWith("/stops?") && req.headers.authorization === "Bearer smoke-token") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ stops: [{ name: "Gaia" }] }));
    } else {
      res.writeHead(400).end();
    }
  });
  await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  try {
    await check({
      UNIR_API_URL: `http://127.0.0.1:${fixture.address().port}`,
      UNIR_API_TOKEN: "smoke-token",
    }, findPlaces);
  } finally {
    await new Promise((resolve) => fixture.close(resolve));
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
