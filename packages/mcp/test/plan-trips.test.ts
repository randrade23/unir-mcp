import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api-client.js";
import { startHttpServer } from "../src/http.js";

async function connect(api: ApiClient, readOnly = false) {
  const s = await startHttpServer(api, { host: "127.0.0.1", port: 0, readOnly });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${s.port}/mcp`)));
  return { client, close: async () => (await client.close(), await s.close()) };
}

describe("plan_trips", () => {
  it("is a read-only tool with 1 to 12 destinations, forwarded to /plan-many in order", async () => {
    const get = vi.fn(async () => ({ provider: "unir", results: [] }));
    const { client, close } = await connect({ get } as unknown as ApiClient, true);
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === "plan_trips")!;
      expect(tool.annotations?.readOnlyHint).toBe(true);
      const to = (tool.inputSchema.properties as Record<string, { minItems?: number; maxItems?: number }>).to!;
      expect([to.minItems, to.maxItems]).toEqual([1, 12]);
      expect(tool.inputSchema.required).toEqual(["from", "to"]);

      await client.callTool({ name: "plan_trips", arguments: { from: "prg:mai:552", to: ["b", "a"], limit: 2 } });
      expect(get).toHaveBeenCalledWith("/plan-many", expect.objectContaining({ from: "prg:mai:552", to: ["b", "a"], limit: 2 }));

      expect((await client.callTool({ name: "plan_trips", arguments: { from: "x", to: [] } })).isError).toBe(true);
      expect((await client.callTool({ name: "plan_trips", arguments: { from: "x", to: Array(13).fill("y") } })).isError).toBe(true);
    } finally {
      await close();
    }
  });

  it("sends one `to` parameter per destination", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
    try {
      await new ApiClient("http://api.test").get("/plan-many", { from: "a b", to: ["x", "y z"], limit: undefined });
      expect(String(fetchMock.mock.calls[0]![0])).toBe("http://api.test/plan-many?from=a+b&to=x&to=y+z");
    } finally {
      fetchMock.mockRestore();
    }
  });
});
