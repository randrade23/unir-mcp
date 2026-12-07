import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { HubClient } from "./hub/client.js";

const port = Number(process.env.PORT ?? 8788);
const hostname = process.env.HOST ?? "127.0.0.1";
const hub = new HubClient({
  baseUrl: process.env.TML_HUB_URL || undefined,
  organizationId: process.env.TML_HUB_ORG || undefined,
});
const app = createApp({ hub, apiToken: process.env.UNIR_API_TOKEN || undefined });

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`unir api listening on http://${info.address}:${info.port}`);
});
