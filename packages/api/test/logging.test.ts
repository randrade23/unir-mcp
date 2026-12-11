import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { HubApiError, HubClient } from "../src/hub/client.js";
import { errorMeta } from "../src/lib/log.js";
import { fixtureHub, NOW, PLANNER_PLANS } from "./helpers.js";

const COORDS = "41.1839,-8.5381";
const NEAR = `/stops?near=${COORDS}`;
const PLAN = `/plan?from=${COORDS}&to=41.1495,-8.6108&after=08:00`;

let lines: string[];
beforeEach(() => {
  lines = [];
  const grab = (...args: unknown[]) => void lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a) + String((a as Error)?.stack ?? ""))).join(" "));
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
  vi.spyOn(process.stdout, "write").mockImplementation((s) => (grab(String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s) => (grab(String(s)), true));
});
afterEach(() => vi.restoreAllMocks());

const echoes = (s: string) => /41\.18|8\.53|41\.14|8\.61|41\.25|8\.70|near|from=|latitude/.test(s);
const appWith = (fetchImpl: typeof fetch) => createApp({ hub: new HubClient({ fetchImpl }), now: () => NOW });

describe("logs carry metadata only", () => {
  it("logs nothing on success, whatever the arguments", async () => {
    const { hub } = fixtureHub({ "/53JAZ/plans": PLANNER_PLANS, "/53JAZ/eta": [] });
    const app = createApp({ hub, now: () => NOW });
    expect((await app.request(NEAR)).status).toBe(200);
    const planned = await app.request("/plan?from=41.2540,-8.7068&to=prg:mai:518&date=2026-12-08&after=07:55");
    expect(planned.status).toBe(200);
    expect(lines).toEqual([]);
  });

  it("logs nothing for a rejected request", async () => {
    const { hub } = fixtureHub();
    const res = await createApp({ hub, now: () => NOW }).request(`/plan?from=${COORDS}`);
    expect(res.status).toBe(400);
    expect(lines.join("\n")).not.toMatch(/41\.18/);
  });

  it("an unexpected error whose message carries the request URL logs only name, code, route, status, duration", async () => {
    const app = appWith((async (url: string) => {
      throw Object.assign(new Error(`fetch failed ${url}?near=${COORDS}`), { code: "ECONNRESET", cause: new Error(COORDS) });
    }) as unknown as typeof fetch);
    const res = await app.request(NEAR);
    expect(res.status).toBe(500);
    expect(lines).toHaveLength(1);
    expect(echoes(lines[0]!)).toBe(false);
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(entry).toMatchObject({ route: "/stops", method: "GET", status: 500, error: { name: "Error", code: "ECONNRESET" } });
    expect(typeof entry.durationMs).toBe("number");
    expect(Object.keys(entry).sort()).toEqual(["durationMs", "error", "level", "method", "msg", "route", "status"]);
  });

  it("a hub error is logged without its message, and its response does not echo the query", async () => {
    const app = appWith((async (url: string) => Response.json({ data: null, error: `bad request ${url}`, status_code: "500" }, { status: 500 })) as unknown as typeof fetch);
    const res = await app.request(PLAN);
    expect(res.status).toBe(502);
    expect(lines).toHaveLength(1);
    expect(echoes(lines[0]!)).toBe(false);
    expect(JSON.parse(lines[0]!)).toMatchObject({ route: "/plan", status: 502, error: { name: "HubApiError" } });
  });

  it("an upstream timeout is logged as metadata", async () => {
    const app = appWith((async () => {
      throw Object.assign(new Error(`timed out ${COORDS}`), { name: "TimeoutError" });
    }) as unknown as typeof fetch);
    expect((await app.request(PLAN)).status).toBe(504);
    expect(echoes(lines.join("\n"))).toBe(false);
    expect(JSON.parse(lines[0]!)).toMatchObject({ status: 504, error: { name: "TimeoutError" } });
  });

  it("logs the route pattern, not path parameters", async () => {
    const app = appWith((async () => {
      throw new Error("x");
    }) as unknown as typeof fetch);
    expect((await app.request("/stops/prg:mai:552")).status).toBe(500);
    expect(JSON.parse(lines[0]!).route).toBe("/stops/:stop");
  });
});

describe("hub errors name the route, not the query string", () => {
  it("strips the query from message and path", async () => {
    const hub = new HubClient({ fetchImpl: (async () => Response.json({ data: null, error: "boom", status_code: "500" }, { status: 500 })) as unknown as typeof fetch });
    const err = (await hub.get(`/motis/geocode?text=${COORDS}`).catch((e: unknown) => e)) as HubApiError;
    expect(err).toBeInstanceOf(HubApiError);
    expect(err.message).toBe("TML hub: boom (/motis/geocode)");
    expect(err.path).toBe("/motis/geocode");
    const html = new HubClient({ fetchImpl: (async () => new Response("<html>", { status: 502 })) as unknown as typeof fetch });
    const e2 = (await html.get(`/motis/plan?fromPlace=${COORDS}`).catch((e: unknown) => e)) as HubApiError;
    expect(e2.message + e2.path).not.toMatch(/41\.18|fromPlace/);
  });
});

describe("errorMeta", () => {
  it("drops free-text names and codes", () => {
    expect(errorMeta({ name: `E ${COORDS}`, code: COORDS })).toEqual({ name: "Error" });
    expect(errorMeta("41.1839,-8.5381")).toEqual({ name: "Error" });
  });
});
