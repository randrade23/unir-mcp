import { readFileSync } from "node:fs";
import { HubClient } from "../src/hub/client.js";
import type { HubEnvelope } from "../src/hub/types.js";

export const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as T;
export const data = <T>(name: string): T => fixture<HubEnvelope<T>>(name).data;

const ROUTES: Record<string, string> = {
  "/53JAZ/agencies": "agencies.json",
  "/53JAZ/network/stops": "stops.json",
  "/53JAZ/network/lines": "lines.json",
  "/53JAZ/network/patterns/[KJTOU]rt:5001:0:1": "pattern-KJTOU-5001-0-1.json",
};

const HTML_404 = "<!DOCTYPE html><html><head><title>GO | 404 Not Found</title></head></html>";

/** A HubClient whose fetch serves recorded fixtures; unknown paths get the hub's HTML 404. */
export function fixtureHub(extra: Record<string, unknown> = {}): { hub: HubClient; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname.replace(/^\/hub\/api\/v1/, ""));
    calls.push(path + url.search);
    if (path in extra) return Response.json({ data: extra[path], error: null, status_code: "200", generated_at: null, timestamp: 0 });
    const file = ROUTES[path];
    if (!file) return new Response(HTML_404, { status: 404, headers: { "content-type": "text/html" } });
    return new Response(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { hub: new HubClient({ fetchImpl }), calls };
}
