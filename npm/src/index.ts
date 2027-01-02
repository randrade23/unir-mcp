#!/usr/bin/env node
import { createApp } from "../../packages/api/src/app.js";
import { HubClient } from "../../packages/api/src/hub/client.js";
import { ApiClient } from "../../packages/mcp/src/api-client.js";
import { runMcp } from "../../packages/mcp/src/run.js";

async function embeddedClient(): Promise<ApiClient> {
  const hub = new HubClient({
    baseUrl: process.env.TML_HUB_URL || undefined,
    organizationId: process.env.TML_HUB_ORG || undefined,
  });
  const app = createApp({ hub });
  return new ApiClient("http://in-process", undefined, async (url, init) => {
    const signal = init?.signal;
    if (!signal) return app.request(url, init);

    // In-process routing receives the signal, but a handler may not honor it.
    signal.throwIfAborted();
    let abort: (() => void) | undefined;
    const timeout = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([app.request(url, init), timeout]);
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  });
}

const url = process.env.UNIR_API_URL;
const api = url ? new ApiClient(url, process.env.UNIR_API_TOKEN || undefined) : await embeddedClient();
await runMcp(api);
