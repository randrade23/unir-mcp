#!/usr/bin/env node
import { ApiClient } from "./api-client.js";
import { runMcp } from "./run.js";

const api = new ApiClient(process.env.UNIR_API_URL ?? "http://127.0.0.1:8788", process.env.UNIR_API_TOKEN || undefined);
await runMcp(api);
