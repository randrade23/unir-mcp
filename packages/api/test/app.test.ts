import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { normalize } from "../src/lib/text.js";
import { haversineMeters, parseLatLon } from "../src/lib/geo.js";
import { serviceTimeToEpoch } from "../src/lib/time.js";
import { fixtureHub, NOW, PLANNER_PLANS } from "./helpers.js";
import { STATION_STOPS, STOPS } from "./network-data.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function makeApp(extra: Record<string, unknown> = {}) {
  const { hub, calls } = fixtureHub(extra);
  return { app: createApp({ hub, now: () => NOW }), calls };
}

async function get(app: ReturnType<typeof createApp>, path: string): Promise<{ status: number; body: Json }> {
  const res = await app.request(path);
  return { status: res.status, body: await res.json() };
}

const brief = (d: Json) => [d.line, d.scheduledTime, d.estimatedTime, d.delayMinutes, d.serviceDate];

describe("GET /stops", () => {
  it("finds by name, accent-insensitive, with context to disambiguate", async () => {
    const { body } = await get(makeApp().app, "/stops?query=alvora%20igreja");
    expect(body.stops[0].id).toBe("prg:alv:1");
    expect(body.stops[0].lots).toHaveLength(2);
  });

  it("lists repeated names with locality and municipality, in a stable order", async () => {
    const { app } = makeApp();
    const a = await get(app, "/stops?query=Igreja&limit=50");
    const b = await get(app, "/stops?query=igreja&limit=50");
    const exact = a.body.stops.filter((s: Json) => s.name === "Igreja");
    expect(exact.length).toBeGreaterThanOrEqual(4);
    expect(exact.every((s: Json) => s.municipality)).toBe(true);
    expect(b.body).toEqual(a.body);
  });

  it("shows the directions departing from each stop (all lots), leaving out trips that end there", async () => {
    const { body } = await get(makeApp().app, "/stops/prg:alv:1");
    expect(body.stop.directions).toEqual([
      { line: "1012", headsign: "Cinco Fontes (via Alvora)" },
      { line: "2001", headsign: "Vale Novo (via Alvora)" },
    ]);
  });

  it("filters by municipality and rejects unknown ones", async () => {
    const { app } = makeApp();
    const ok = await get(app, "/stops?query=igreja&municipality=alvora");
    expect(ok.body.stops.every((s: Json) => s.municipality === "Alvora")).toBe(true);
    const bad = await get(app, "/stops?query=igreja&municipality=Lisboa");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("UNKNOWN_MUNICIPALITY");
  });

  it("searches near coordinates, sorted by distance", async () => {
    const { body } = await get(makeApp().app, "/stops?near=41.47,-9.42&radius=300");
    expect(body.place).toMatchObject({ source: "coordinates", latitude: 41.47 });
    expect(body.stops[0]).toMatchObject({ id: "prg:alv:1", distanceM: 0 });
    const d = body.stops.map((s: Json) => s.distanceM);
    expect(d).toEqual([...d].sort((x: number, y: number) => x - y));
  });

  const near = async (text: string, extra: Record<string, unknown> = {}) => {
    const { app, calls } = makeApp(extra);
    const res = await get(app, `/stops?near=${encodeURIComponent(text)}&radius=200`);
    return { ...res, calls };
  };
  /** The base network's three lists: all a stop search may ask the hub for. */
  const NETWORK_PATHS = ["/53JAZ/agencies", "/53JAZ/network/lines", "/53JAZ/network/stops"];
  const hubOnly = (calls: string[]) => expect(calls.filter((c) => !NETWORK_PATHS.includes(c) && c !== "/53JAZ/plans")).toEqual([]);

  it("near an exact stop name is that stop, whatever its accents, case and connecting words", async () => {
    for (const text of ["Alvora (Igreja)", "alvora da igreja"]) {
      const { body, calls } = await near(text);
      expect(body.place).toMatchObject({ name: "Alvora (Igreja)", source: "stop", stopIds: ["prg:alv:1"] });
      expect(body.stops[0]).toMatchObject({ id: "prg:alv:1", distanceM: 0 });
      hubOnly(calls);
    }
  });

  it("near a stop id, pole or hub, is that pole", async () => {
    for (const id of ["prg:alv:1", "200001"]) {
      expect((await near(id)).body.place).toMatchObject({ source: "stop", stopIds: ["prg:alv:1"] });
    }
    expect((await near("prg:zzz:999")).body.error.code).toBe("STOP_NOT_FOUND");
  });

  it("near a name used in places far apart lists the candidates, never picking one", async () => {
    const { status, body, calls } = await near("Igreja");
    expect(status).toBe(409);
    expect(body.error.code).toBe("STOP_AMBIGUOUS");
    const { candidates, totalCandidates } = body.error.details;
    expect(candidates.length).toBeGreaterThan(1);
    expect(totalCandidates).toBe(candidates.length);
    for (const c of candidates) {
      expect(c).toMatchObject({ name: "Igreja", stopIds: expect.any(Array), municipality: expect.any(String), lines: expect.any(Array) });
    }
    hubOnly(calls);
  });

  it("takes the poles of one name nearby as one place, and lists at most 20 places", async () => {
    const record = STOPS.find((s) => s.flags[0]!.stop_id === "prg:alv:1")!;
    const pole = (n: number, latitude: number) => ({
      ...record,
      _id: String(900000 + n),
      name: "Largo Novo",
      latitude,
      longitude: -8.6,
      legacy_ids: [`prg:mai:9${n}`],
      flags: [{ ...record.flags[0], stop_id: `prg:mai:9${n}` }],
    });
    const close = await near("Largo Novo", { "/53JAZ/network/stops": [pole(10, 41.2), pole(11, 41.201)] });
    expect(close.body.place).toEqual({ name: "Largo Novo", latitude: 41.2005, longitude: -8.6, source: "stop", stopIds: ["prg:mai:910", "prg:mai:911"] });
    const many = await near("Largo Novo", { "/53JAZ/network/stops": Array.from({ length: 25 }, (_, i) => pole(10 + i, 41 + i / 100)) });
    expect(many.body.error.details.candidates).toHaveLength(20);
    expect(many.body.error.details.totalCandidates).toBe(25);
  });

  it("refuses any other text, without repeating it, and sends it nowhere", async () => {
    for (const text of ["Hospital Secreto", "Rua Secreta, 12", "Alvora Igreja Secreta", "95,-8 secreto"]) {
      const { status, body, calls } = await near(text);
      expect(status, text).toBe(404);
      expect(body.error, text).toEqual({
        code: "PLACE_NOT_FOUND",
        message:
          'Unknown place. This server accepts an exact stop name, a stop id or "lat,lon", not other place names or addresses. Search stop names with find_stops (query).',
      });
      hubOnly(calls);
    }
  });

  describe("a train station with several poles", () => {
    // The base network plus the poles around Vale Novo station and two in another town.
    const station = () => makeApp({ "/53JAZ/network/stops": [...STOPS, ...STATION_STOPS] }).app;
    const STATION_POLES = ["prg:gan:1", "prg:gan:2", "prg:gan:3", "prg:gan:4"];

    it("finds the station's stops by name, ignoring 'de' and word order", async () => {
      const { body } = await get(station(), "/stops?query=Esta%C3%A7%C3%A3o%20do%20Vale%20Novo");
      expect(body.stops[0].id).toBe("prg:gan:4"); // "Vale Novo (Estação)"
      // The poles named just "Estação" are found through their parish, Vale Novo.
      expect(body.stops.map((s: Json) => s.id).sort()).toEqual(STATION_POLES);
    });

    it("takes the station's stop name in near", async () => {
      const { status, body } = await get(station(), "/stops?near=vale%20novo%20esta%C3%A7%C3%A3o&radius=300");
      expect(status).toBe(200);
      expect(body.place).toMatchObject({ name: "Vale Novo (Estação)", source: "stop" });
      expect(body.stops.map((s: Json) => s.id)).toEqual(expect.arrayContaining(STATION_POLES));
    });
  });

  it("needs a query or near", async () => {
    const { status, body } = await get(makeApp().app, "/stops");
    expect(status).toBe(400);
    expect(body.error.code).toBe("MISSING_QUERY");
  });
});

describe("GET /stops/:stop", () => {
  it("accepts a pole id or any of its hub ids, and rejects names", async () => {
    const { app } = makeApp();
    expect((await get(app, "/stops/prg:alv:1")).body.stop.id).toBe("prg:alv:1");
    expect((await get(app, "/stops/200001")).body.stop.id).toBe("prg:alv:1");
    const bad = await get(app, `/stops/${encodeURIComponent("Alvora (Igreja)")}`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_STOP_ID");
  });
});

describe("GET /stops/:stop/departures", () => {
  it("merges live ETAs into the timetable, from now on, incl. trips past midnight", async () => {
    const { body } = await get(makeApp().app, "/stops/prg:mar:30/departures");
    expect(body.after).toBe("2026-12-07T08:00:00+00:00");
    expect(body.realtimeAvailable).toBe(true);
    expect(body.departures.map(brief)).toEqual([
      ["1001", "08:30", "08:33", 3, "2026-12-07"],
      ["1001", "00:10", null, null, "2026-12-07"], // 24:10 on the 7th's service
    ]);
    expect(body.departures[0]).toMatchObject({
      tripId: "[PLAN1][KONE1]WK:1001:0:1:0755",
      vehicleId: "[KONE1]1-205", // qualified from the bare ETA fleet number + the trip's agency
      realtime: true,
      hubStopId: "100030",
      headsign: "Cinco Fontes (Metro)",
      lot: "UT1",
    });
    expect(body.unmatchedRealtime.map((u: Json) => u.tripId)).toEqual(["[PLAN1][KONE1]WK:9999:0:1:0800"]);
  });

  it("matches an ETA that names another lot's record of the same pole, and reports arrivals separately", async () => {
    const { body } = await get(makeApp().app, "/stops/prg:alv:1/departures");
    expect(body.departures.map(brief)).toEqual([["2001", "08:12", "08:15", 3, "2026-12-07"]]);
    // The departure carries the UT2 record of the pole, not the UT1 one the ETA named.
    expect(body.departures[0]).toMatchObject({ hubStopId: "200001", lot: "UT2" });
    expect(body.arrivalsOnly).toBe(1); // 1012 07:30 ends here at 08:05
    expect(body.unmatchedRealtime).toEqual([]);
  });

  it("uses the holiday service on 8 Dec and keeps the trip from the night before", async () => {
    const { body } = await get(makeApp().app, "/stops/prg:mar:30/departures?date=2026-12-08");
    expect(body.realtimeAvailable).toBe(false);
    expect(body.departures.map(brief)).toEqual([
      ["1001", "00:10", null, null, "2026-12-07"],
      ["1001", "09:35", null, null, "2026-12-08"],
    ]);
  });

  it("filters by line, and says when a line does not call at the stop", async () => {
    const { app } = makeApp();
    const ok = await get(app, "/stops/prg:alv:1/departures?line=2001&after=00:00");
    expect(ok.body.departures.map((d: Json) => d.line)).toEqual(["2001"]);
    const bad = await get(app, "/stops/prg:alv:1/departures?line=1001");
    expect(bad.status).toBe(404);
    expect(bad.body.error.code).toBe("LINE_NOT_AT_STOP");
  });

  it("reports which lots have a timetable, and refuses dates no plan covers", async () => {
    const { app } = makeApp();
    const { body } = await get(app, "/stops/prg:mar:30/departures");
    expect(body.timetable.lots.map((l: Json) => `${l.lot}:${l.planId}`)).toEqual(["UT1:PLAN1", "UT2:PLAN2"]);
    expect(body.timetable.lotsWithoutTimetable).toEqual(["UT3", "UT4", "UT5", "UT6"]);
    const out = await get(app, "/stops/prg:mar:30/departures?date=2027-02-05");
    expect(out.status).toBe(400);
    expect(out.body.error.code).toBe("DATE_OUTSIDE_TIMETABLE");
  });

  it("only takes stop ids", async () => {
    const { status, body } = await get(makeApp().app, "/stops/Cruzeiro%20do%20Mar/departures");
    expect(status).toBe(400);
    expect(body.error.code).toBe("INVALID_STOP_ID");
  });
});

describe("GET /lines", () => {
  it("finds by exact number first, then prefix", async () => {
    const { app } = makeApp();
    const { body } = await get(app, "/lines?query=1001");
    expect(body.lines[0]).toMatchObject({ id: "1001", lot: "UT1", hubLineId: "[KONE1]1001" });
    const prefix = await get(app, "/lines?query=10");
    expect(prefix.body.lines.every((l: Json) => l.id.startsWith("10"))).toBe(true);
  });

  it("finds by locality served", async () => {
    const { body } = await get(makeApp().app, "/lines?query=praia%20funda");
    expect(body.lines.map((l: Json) => l.id)).toContain("1001");
  });
});

describe("GET /line-colors", () => {
  it("gives every line once, as #RRGGBB", async () => {
    const { status, body } = await get(makeApp().app, "/line-colors");
    expect(status).toBe(200);
    const numbers = body.lines.map((l: Json) => l.line);
    expect(numbers).toContain("1001");
    expect(new Set(numbers).size).toBe(numbers.length);
    for (const l of body.lines) for (const c of [l.color, l.textColor]) if (c !== null) expect(c).toMatch(/^#[0-9A-F]{6}$/);
    expect(body.lines.some((l: Json) => l.color)).toBe(true);
  });
});

describe("GET /lines/:line", () => {
  it("returns each direction's ordered stops and its service on the date", async () => {
    const { status, body } = await get(makeApp().app, "/lines/1001?date=2026-12-07");
    expect(status).toBe(200);
    const [dir] = body.directions;
    expect(dir).toMatchObject({ patternId: "[KONE1]rt:1001:0:1", direction: 0, headsign: "Cinco Fontes (Metro)", runsOnDate: true, tripsOnDate: 2 });
    expect(dir.stops.map((s: Json) => s.stopId)).toEqual(["prg:mar:50", "prg:mar:20", "prg:mar:30", "prg:mar:40"]);
    expect(dir.stops[2]).toMatchObject({ name: "Cruzeiro Do Mar", known: true, distance: 9.1 });
    expect(dir.nextServiceDate).toBe("2026-12-07");
  });

  it("counts the holiday's trips", async () => {
    const { body } = await get(makeApp().app, "/lines/1001?date=2026-12-08");
    expect(body.directions[0]).toMatchObject({ runsOnDate: true, tripsOnDate: 1 });
  });

  it("404s an unknown line and 400s a bad date", async () => {
    const { app } = makeApp();
    expect((await get(app, "/lines/9999")).body.error.code).toBe("LINE_NOT_FOUND");
    expect((await get(app, "/lines/1001?date=2026-02-30")).body.error.code).toBe("INVALID_DATE");
  });
});

describe("GET /lines/:line/schedule", () => {
  it("lists departures from the first stop, or from a given stop", async () => {
    const { app } = makeApp();
    const first = await get(app, "/lines/1001/schedule?date=2026-12-07");
    expect(first.body.directions[0].stop).toEqual({ id: "prg:mar:50", name: "Pescadores" });
    expect(first.body.directions[0].trips.map((t: Json) => [t.time, t.endTime])).toEqual([
      ["07:55", "08:50"],
      ["23:50", "00:30"],
    ]);
    const atStop = await get(app, "/lines/1001/schedule?date=2026-12-07&stop=prg:mar:30");
    expect(atStop.body.directions[0].trips.map((t: Json) => t.time)).toEqual(["08:30", "00:10"]);
  });

  it("filters by direction and leaves out directions that only end at the stop", async () => {
    const { app } = makeApp();
    const both = await get(app, "/lines/1012/schedule?date=2026-12-07");
    expect(both.body.directions.map((d: Json) => d.direction)).toEqual([0, 1]);
    const one = await get(app, "/lines/1012/schedule?date=2026-12-07&direction=1");
    expect(one.body.directions.map((d: Json) => d.headsign)).toEqual(["Cinco Fontes (via Alvora)"]);
    const atAlvora = await get(app, "/lines/1012/schedule?date=2026-12-07&stop=prg:alv:1");
    expect(atAlvora.body.directions.map((d: Json) => d.direction)).toEqual([1]);
  });
});

describe("lib", () => {
  it("normalizes text and coordinates", () => {
    expect(normalize("Castêlo Da Maia (Metro)")).toBe("castelo maia metro");
    // Portuguese connecting words are dropped, so "Estação de Rio Tinto" matches "Rio Tinto (Estação)".
    expect(normalize("Estação de Rio Tinto")).toBe("estacao rio tinto");
    expect(normalize("Póvoa de Varzim")).toBe("povoa varzim");
    expect(normalize("Fonte Boa e Rio Tinto")).toBe("fonte boa rio tinto");
    expect(normalize("Rua dos Douradores, das Flores, do Ouro")).toBe("rua douradores flores ouro");
    expect(normalize("prg:gon:1143")).toBe("prg gon 1143");
    expect(normalize(" De ")).toBe("");
    expect(parseLatLon("41.18, -8.66")).toEqual({ lat: 41.18, lon: -8.66 });
    expect(parseLatLon("Hospital Pedro Hispano")).toBeNull();
    expect(Math.round(haversineMeters(41.1797, -8.6731, 41.1797, -8.6631))).toBe(837);
  });

  it("puts service times past 24:00 on the next day, across DST", () => {
    expect(new Date(serviceTimeToEpoch("2026-12-07", "24:10:00")).toISOString()).toBe("2026-12-08T00:10:00.000Z");
    expect(new Date(serviceTimeToEpoch("2026-07-01", "25:00:30")).toISOString()).toBe("2026-07-02T00:00:30.000Z"); // WEST
  });
});

describe("GET /healthz", () => {
  it("answers without calling the hub, even when a token is set", async () => {
    const { hub, calls } = fixtureHub();
    const app = createApp({ hub, now: () => NOW, apiToken: "secret" });
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(calls).toEqual([]);
  });
});
