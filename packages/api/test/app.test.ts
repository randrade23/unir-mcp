import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { haversineMeters, parseLatLon } from "../src/lib/geo.js";
import { normalize } from "../src/lib/text.js";
import { patternForDate } from "../src/services/patterns.js";
import type { HubPattern } from "../src/hub/types.js";
import { data, fixtureHub } from "./helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

async function get(app: ReturnType<typeof createApp>, path: string): Promise<{ status: number; body: Json }> {
  const res = await app.request(path);
  return { status: res.status, body: await res.json() };
}

describe("GET /stops", () => {
  it("finds by name, accent-insensitive, with context to disambiguate", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const { status, body } = await get(app, "/stops?query=maia%20igreja");
    expect(status).toBe(200);
    expect(body.stops[0].id).toBe("prg:mai:552");
    expect(body.stops[0].lots).toHaveLength(2);
  });

  it("lists repeated names with locality and municipality, in a stable order", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const a = await get(app, "/stops?query=Igreja&limit=50");
    const b = await get(app, "/stops?query=igreja&limit=50");
    const exact = a.body.stops.filter((s: Json) => s.name === "Igreja");
    expect(exact.length).toBeGreaterThanOrEqual(4);
    expect(exact.every((s: Json) => s.municipality)).toBe(true);
    expect(b.body).toEqual(a.body);
  });

  it("filters by municipality and rejects unknown ones", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const ok = await get(app, "/stops?query=igreja&municipality=maia");
    expect(ok.body.stops.every((s: Json) => s.municipality === "Maia")).toBe(true);
    const bad = await get(app, "/stops?query=igreja&municipality=Lisboa");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("UNKNOWN_MUNICIPALITY");
  });

  it("searches near coordinates, sorted by distance", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const { body } = await get(app, "/stops?near=41.229525,-8.620803&radius=300");
    expect(body.place).toMatchObject({ source: "coordinates", latitude: 41.229525 });
    expect(body.stops[0]).toMatchObject({ id: "prg:mai:552", distanceM: 0 });
    const d = body.stops.map((s: Json) => s.distanceM);
    expect(d).toEqual([...d].sort((x: number, y: number) => x - y));
  });

  it("geocodes a place within the UNIR area and reports the alternatives", async () => {
    const geocode = [
      { name: "Igreja Matriz", lat: 38.69, lon: -9.42, areas: [{ name: "Cascais", adminLevel: 8, default: true }] }, // outside: dropped
      { name: "Maia (Igreja)", lat: 41.2295, lon: -8.6208, areas: [{ name: "Cidade da Maia", adminLevel: 8, default: true }] },
      { name: "Igreja de Perafita", lat: 41.232, lon: -8.696 },
    ];
    const { hub, calls } = fixtureHub({ "/motis/geocode": geocode });
    const app = createApp({ hub });
    const { body } = await get(app, "/stops?near=Igreja%20da%20Maia&radius=200");
    expect(body.place).toMatchObject({ name: "Maia (Igreja)", area: "Cidade da Maia", source: "geocoder" });
    expect(body.otherPlaces.map((p: Json) => p.name)).toEqual(["Igreja de Perafita"]);
    expect(body.stops[0].id).toBe("prg:mai:552");
    expect(calls.some((c) => c.startsWith("/motis/geocode?text=Igreja+da+Maia"))).toBe(true);
  });

  it("needs a query or near", async () => {
    const { status, body } = await get(createApp({ hub: fixtureHub().hub }), "/stops");
    expect(status).toBe(400);
    expect(body.error.code).toBe("MISSING_QUERY");
  });
});

describe("GET /stops/:stop", () => {
  it("accepts a pole id or any of its hub ids, and rejects names", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    expect((await get(app, "/stops/prg:mai:552")).body.stop.id).toBe("prg:mai:552");
    expect((await get(app, "/stops/146334")).body.stop.id).toBe("prg:mai:552");
    const bad = await get(app, `/stops/${encodeURIComponent("Maia (Igreja)")}`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_STOP_ID");
  });
});

describe("GET /lines", () => {
  it("finds by exact number first, then prefix", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const { body } = await get(app, "/lines?query=5001");
    expect(body.lines[0]).toMatchObject({ id: "5001", lot: "UT1", hubLineId: "[KJTOU]5001" });
    const prefix = await get(app, "/lines?query=50");
    expect(prefix.body.lines.every((l: Json) => l.id.startsWith("50"))).toBe(true);
  });

  it("finds by place served", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const { body } = await get(app, "/lines?query=angeiras");
    expect(body.lines.map((l: Json) => l.id)).toContain("5001");
  });
});

describe("GET /lines/:line", () => {
  it("returns directions with ordered pole ids, and reports patterns the hub lacks", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const { status, body } = await get(app, "/lines/5001?date=2026-12-08");
    expect(status).toBe(200);
    expect(body.unavailablePatterns).toEqual(["[KJTOU]rt:5001:0:2"]); // not in the fixtures -> hub 404
    const [dir] = body.directions;
    expect(dir).toMatchObject({ patternId: "[KJTOU]rt:5001:0:1", direction: 0, headsign: "Sete Bicas (Metro) (via Angeiras)", runsOnDate: true });
    expect(dir.tripsOnDate).toBe(4);
    const seqs = dir.stops.map((s: Json) => s.sequence);
    expect(seqs).toEqual([...seqs].sort((a: number, b: number) => a - b));
    expect(dir.stops.every((s: Json) => /^prg:[a-z]{3}:\d+$/.test(s.stopId))).toBe(true);
    expect(dir.stops.find((s: Json) => s.hubStopId === "281263").stopId).toBe("prg:mat:229");
  });

  it("counts only the trips running on the date (Dec 8 is a public holiday)", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    const { body } = await get(app, "/lines/5001?date=2026-12-07");
    expect(body.directions[0]).toMatchObject({ runsOnDate: true, tripsOnDate: 0 });
  });

  it("404s an unknown line and 400s a bad date", async () => {
    const app = createApp({ hub: fixtureHub().hub });
    expect((await get(app, "/lines/9999")).body.error.code).toBe("LINE_NOT_FOUND");
    expect((await get(app, "/lines/5001?date=2026-02-30")).body.error.code).toBe("INVALID_DATE");
  });
});

describe("patternForDate", () => {
  const [p] = data<HubPattern[]>("pattern-KJTOU-5001-0-1.json");
  const v = (id: string, days: number[], tripIds: string[][]): HubPattern => ({
    ...p!,
    version_id: id,
    valid_on: days,
    trips: tripIds.map((t) => ({ trip_ids: t, service_ids: [], valid_on: days, schedule: [] })),
  });

  it("merges trips of all versions valid on the date, de-duplicated", () => {
    const r = patternForDate([v("b", [20261208], [["t1"], ["t2"]]), v("a", [20261208], [["t2"], ["t3"]])], "2026-12-08")!;
    expect(r.version.version_id).toBe("a");
    expect(r.trips.map((t) => t.trip_ids[0])).toEqual(["t2", "t3", "t1"]);
  });

  it("falls back to the latest version, with no trips, when none runs", () => {
    const r = patternForDate([v("a", [20261101], [["t1"]]), v("b", [20261201], [["t2"]])], "2026-12-25")!;
    expect(r).toMatchObject({ runsOnDate: false, trips: [] });
    expect(r.version.version_id).toBe("b");
  });
});

describe("lib", () => {
  it("normalizes text and coordinates", () => {
    expect(normalize("Castêlo Da Maia (Metro)")).toBe("castelo da maia metro");
    expect(parseLatLon("41.18, -8.66")).toEqual({ lat: 41.18, lon: -8.66 });
    expect(parseLatLon("Hospital Pedro Hispano")).toBeNull();
    expect(Math.round(haversineMeters(41.1797, -8.6731, 41.1797, -8.6631))).toBe(837);
  });
});
