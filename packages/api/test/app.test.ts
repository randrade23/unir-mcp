import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { haversineMeters, parseLatLon } from "../src/lib/geo.js";
import { type Place, placeFit } from "../src/services/network.js";
import { normalize } from "../src/lib/text.js";
import { serviceTimeToEpoch } from "../src/lib/time.js";
import { data, espinhoHub, fixtureHub, NOW, PLANNER_PLANS } from "./helpers.js";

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
    const { body } = await get(makeApp().app, "/stops?query=maia%20igreja");
    expect(body.stops[0].id).toBe("prg:mai:552");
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
    const { body } = await get(makeApp().app, "/stops/prg:mai:552");
    expect(body.stop.directions).toEqual([
      { line: "6012", headsign: "Areosa (via Maia)" },
      { line: "7001", headsign: "Valongo (Centro) (via Maia)" },
    ]);
  });

  it("filters by municipality and rejects unknown ones", async () => {
    const { app } = makeApp();
    const ok = await get(app, "/stops?query=igreja&municipality=maia");
    expect(ok.body.stops.every((s: Json) => s.municipality === "Maia")).toBe(true);
    const bad = await get(app, "/stops?query=igreja&municipality=Lisboa");
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("UNKNOWN_MUNICIPALITY");
  });

  it("searches near coordinates, sorted by distance", async () => {
    const { body } = await get(makeApp().app, "/stops?near=41.229525,-8.620803&radius=300");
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
    const { app, calls } = makeApp({ "/motis/geocode": geocode });
    const { body } = await get(app, "/stops?near=Igreja%20da%20Maia&radius=200");
    expect(body.place).toMatchObject({ name: "Maia (Igreja)", area: "Cidade da Maia", source: "geocoder" });
    expect(body.place.partialMatch).toBeUndefined();
    expect(body.otherPlaces.map((p: Json) => p.name)).toEqual(["Igreja de Perafita"]);
    expect(body.stops[0].id).toBe("prg:mai:552");
    expect(calls.some((c) => c.startsWith("/motis/geocode?text=Igreja+da+Maia"))).toBe(true);
  });

  it("asks the hub geocoder once per place and 10 minutes, even when asked at once", async () => {
    const geocode = [{ name: "Maia (Igreja)", lat: 41.2295, lon: -8.6208, areas: [{ name: "Cidade da Maia", adminLevel: 8, default: true }] }];
    const { hub, calls } = fixtureHub({ "/motis/geocode": geocode });
    let clock = NOW;
    const app = createApp({ hub, now: () => clock });
    const asks = () => calls.filter((c) => c.startsWith("/motis/geocode")).length;
    await Promise.all(Array.from({ length: 8 }, () => get(app, "/stops?near=Igreja%20da%20Maia")));
    expect(asks()).toBe(1);
    await get(app, "/stops?near=Igreja%20da%20Maia&radius=100");
    expect(asks()).toBe(1);
    await get(app, "/stops?near=Outra%20Igreja");
    expect(asks()).toBe(2);
    clock += 11 * 60_000;
    await get(app, "/stops?near=Igreja%20da%20Maia");
    expect(asks()).toBe(3);
  });

  it("does not keep a failed geocoder answer", async () => {
    let fail = true;
    const { hub } = fixtureHub({});
    const real = hub.get.bind(hub);
    hub.get = (async (path: string) => {
      if (path.startsWith("/motis/geocode") && fail) throw new Error("boom");
      if (path.startsWith("/motis/geocode")) return [{ name: "Maia (Igreja)", lat: 41.2295, lon: -8.6208 }];
      return real(path);
    }) as typeof hub.get;
    const app = createApp({ hub, now: () => NOW });
    expect((await app.request("/stops?near=Igreja")).status).toBeGreaterThanOrEqual(500);
    fail = false;
    expect((await app.request("/stops?near=Igreja")).status).toBe(200);
  });

  describe("ranks the geocoder's answers", () => {
    const hit = (name: string, area: string, lat = 41.2295, lon = -8.6208) => ({ name, lat, lon, areas: [{ name: area, adminLevel: 8, default: true }] });
    const places = async (geocode: unknown[], near: string) => {
      const { body } = await get(makeApp({ "/motis/geocode": geocode }).app, `/stops?near=${encodeURIComponent(near)}`);
      return [body.place.name, ...(body.otherPlaces ?? []).map((p: Json) => p.name)];
    };

    it("puts a place named by the query above a place inside it that the geocoder lists first", async () => {
      // Recorded 2026-12-18: the bookshop was answered as the place, the university third.
      const geocode = [
        hit("Livraria da Universidade de Aveiro", "Glória e Vera Cruz"),
        hit("Biblioteca da Universidade de Aveiro", "Glória e Vera Cruz"),
        hit("Universidade de Aveiro", "Glória e Vera Cruz"),
        hit("Universidade de Aveiro", "Aradas"),
        hit("Cantina de Santiago - Universidade de Aveiro", "Glória e Vera Cruz"),
      ];
      expect(await places(geocode, "Universidade de Aveiro")).toEqual([
        "Universidade de Aveiro",
        "Universidade de Aveiro",
        "Livraria da Universidade de Aveiro",
        "Biblioteca da Universidade de Aveiro",
        "Cantina de Santiago - Universidade de Aveiro",
      ]);
    });

    it("keeps the geocoder's order among names that begin with the query: the parish, not the hamlet named exactly", async () => {
      const geocode = [hit("Baguim do Monte", "Rio Tinto"), hit("Baguim", "Alfena"), hit("Capela de Baguim", "Rio Tinto")];
      expect(await places(geocode, "Baguim")).toEqual(["Baguim do Monte", "Baguim", "Capela de Baguim"]);
      expect(await places([geocode[1], geocode[0]], "Baguim")).toEqual(["Baguim", "Baguim do Monte"]);
    });

    describe("prefers places inside the area UNIR serves", () => {
      // The fixture network spans Gaia to Maia; 41.05,-8.70 is inside its bounding box but over 1 km from every stop,
      // like the parish "Espinho" near Braga is inside the live network's box.
      const far = { lat: 41.05, lon: -8.7 };
      const named = (name: string, area: string, at: { lat: number; lon: number }, extra: string[] = []) => ({
        name,
        ...at,
        areas: [...extra.map((n) => ({ name: n, adminLevel: 7 })), { name: area, adminLevel: 8, default: true }],
      });
      const maia = { lat: 41.2295, lon: -8.6208 };

      it("answers the namesake that has UNIR stops nearby, not the one listed first that has none", async () => {
        const geocode = [named("Espinho", "Espinho", far, ["Braga"]), named("Espinho", "Espinho", maia, ["Aveiro"])];
        const { body } = await get(makeApp({ "/motis/geocode": geocode }).app, "/stops?near=Espinho");
        expect(body.place).toMatchObject({ latitude: maia.lat, longitude: maia.lon });
        expect(body.stops.length).toBeGreaterThan(0);
        expect(body.otherPlaces).toEqual([expect.objectContaining({ latitude: far.lat })]);
      });

      it("plans to the served namesake instead of failing with NO_STOPS_NEARBY", async () => {
        const geocode = [named("Espinho", "Espinho", far), named("Espinho", "Espinho", maia)];
        const { app } = makeApp({ "/motis/geocode": geocode, "/53JAZ/plans": PLANNER_PLANS, "/53JAZ/eta": [] });
        const res = await app.request("/plan?from=Espinho&to=prg:mai:518&after=07:55");
        expect(res.status).not.toBe(404);
        expect(((await res.json()) as Json).from).toMatchObject({ type: "place", latitude: maia.lat });
      });

      it("still prefers the town named by its own area over a shop of that name elsewhere in the area", async () => {
        const geocode = [named("Espinho Cópia", "Mafamude", maia, ["Vila Nova de Gaia"]), named("Espinho", "Espinho", { lat: 41.2296, lon: -8.6207 })];
        const { body } = await get(makeApp({ "/motis/geocode": geocode }).app, "/stops?near=Espinho");
        expect(body.place.name).toBe("Espinho");
      });

      it("does not let a weaker match that has stops nearby beat an exact match that has none", async () => {
        const geocode = [named("Livraria Espinho", "Maia", maia), named("Espinho", "Espinho", far)];
        const { body } = await get(makeApp({ "/motis/geocode": geocode }).app, "/stops?near=Espinho");
        expect(body.place).toMatchObject({ name: "Espinho", latitude: far.lat });
      });

      it("keeps today's answer when the only candidate is outside the area: no stops nearby", async () => {
        const { app } = makeApp({ "/motis/geocode": [named("Espinho", "Espinho", far)], "/53JAZ/plans": PLANNER_PLANS, "/53JAZ/eta": [] });
        const stops = await get(app, "/stops?near=Espinho");
        expect(stops.body.place).toMatchObject({ latitude: far.lat });
        expect(stops.body.stops).toEqual([]);
        const plan = await get(app, "/plan?from=Espinho&to=prg:mai:518&after=07:55");
        expect(plan.status).toBe(404);
        expect(plan.body.error?.code ?? plan.body.code).toBe("NO_STOPS_NEARBY");
      });

      it("keeps the fit and the geocoder's order when every candidate is inside the area", async () => {
        const geocode = [named("Baguim do Monte", "Rio Tinto", maia), named("Baguim", "Alfena", maia), named("Capela de Baguim", "Rio Tinto", maia)];
        expect(await places(geocode, "Baguim")).toEqual(["Baguim do Monte", "Baguim", "Capela de Baguim"]);
      });

      it("does not touch coordinates or exact stop ids", async () => {
        const { app } = makeApp({ "/motis/geocode": [named("Espinho", "Espinho", maia)] });
        expect((await get(app, `/stops?near=${far.lat},${far.lon}`)).body.place).toMatchObject({ source: "coordinates", latitude: far.lat });
        expect((await get(app, "/stops?query=maia%20igreja")).body.stops[0].id).toBe("prg:mai:552");
      });
    });

    it("ranks by the words the name begins with, after accents, case and connecting words", () => {
      const p = (name: string, area: string | null = null): Place => ({ name, area, latitude: 0, longitude: 0, source: "geocoder" });
      const q = normalize("universidade de aveiro");
      expect(placeFit(p("Universidade de Aveiro"), q)).toBe(101);
      expect(placeFit(p("UNIVERSIDADE DE AVEIRO - Reitoria"), q)).toBe(101);
      expect(placeFit(p("Livraria da Universidade de Aveiro"), q)).toBe(100);
      expect(placeFit(p("Aveiro Universidade"), q)).toBe(100);
      expect(placeFit(p("Universidade", "Aveiro"), q)).toBeLessThan(100);
      expect(placeFit(p("Universidade do Porto"), q)).toBe(0);
    });
  });

  describe("names a place by its town or parish, not by a union of parishes", () => {
    it("Casa da Música is in Porto; the union stays as parish (recorded 2026-12-22)", async () => {
      const app = createApp({ hub: espinhoHub().hub, now: () => NOW });
      const { body } = await get(app, `/stops?near=${encodeURIComponent("Casa da Música")}`);
      expect(body.place).toMatchObject({ name: "Casa da Música", area: "Porto", parish: "Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória" });
      expect(body.otherPlaces.map((p: Json) => p.area)).not.toContain("Cedofeita, Santo Ildefonso, Sé, Miragaia, São Nicolau e Vitória");
      const espinho = (await get(app, "/stops?near=Espinho")).body.place;
      expect(espinho).toMatchObject({ name: "Espinho", area: "Espinho" });
      expect(espinho.parish).toBeUndefined();
    });

    it("still ranks by the parish the geocoder gives: Rio Tinto (Gondomar) over Fonte Boa e Rio Tinto (Esposende)", async () => {
      const { body } = await get(
        makeApp({
          "/53JAZ/network/stops": [...data<unknown[]>("stops.json"), ...data<unknown[]>("stops-rio-tinto.json")],
          "/motis/geocode": data<unknown[]>("geocode-estacao-rio-tinto.json"),
        }).app,
        "/stops?near=Esta%C3%A7%C3%A3o%20de%20Rio%20Tinto&radius=300",
      );
      expect(body.place).toMatchObject({ name: "Praça da Estação", area: "Rio Tinto" });
      const esposende = body.otherPlaces.find((p: Json) => p.name === "Estação de serviço");
      expect(esposende).toMatchObject({ area: "Esposende", parish: "Fonte Boa e Rio Tinto" });
    });
  });

  describe("Rio Tinto train station (recorded hub data)", () => {
    // The fixture network plus the poles around Rio Tinto station and two in Apúlia (Esposende). The Apúlia poles
    // matter: they stretch the network box north far enough that the geocoder's wrong answer (a service station in
    // "Fonte Boa e Rio Tinto", Esposende) is inside it, as it is on the live network.
    const rioTinto = () =>
      makeApp({
        "/53JAZ/network/stops": [...data<unknown[]>("stops.json"), ...data<unknown[]>("stops-rio-tinto.json")],
        "/motis/geocode": data<unknown[]>("geocode-estacao-rio-tinto.json"),
      }).app;
    const STATION_POLES = ["prg:gon:387", "prg:gon:830", "prg:gon:856", "prg:gon:859"];

    it("finds the station's stops by name, ignoring 'de' and word order", async () => {
      const { body } = await get(rioTinto(), "/stops?query=Esta%C3%A7%C3%A3o%20de%20Rio%20Tinto");
      expect(body.stops[0].id).toBe("prg:gon:856"); // "Rio Tinto (Estação)"
      // The poles named just "Estação" are found through their parish, Rio Tinto.
      expect(body.stops.map((s: Json) => s.id).sort()).toEqual(STATION_POLES);
    });

    it("places the station in Rio Tinto (Gondomar), not in Fonte Boa e Rio Tinto (Esposende)", async () => {
      const { status, body } = await get(rioTinto(), "/stops?near=Esta%C3%A7%C3%A3o%20de%20Rio%20Tinto&radius=300");
      expect(status).toBe(200);
      expect(body.place.area).toBe("Rio Tinto");
      expect(body.place.partialMatch).toBeUndefined();
      expect(body.place.latitude).toBeCloseTo(41.185, 2);
      expect(body.stops.map((s: Json) => s.id)).toEqual(expect.arrayContaining(STATION_POLES));
    });
  });

  it("keeps the geocoder's order when no answer accounts for every word (e.g. a typo)", async () => {
    const geocode = [
      { name: "Hospital Pedro Hispano", lat: 41.1797, lon: -8.6731, areas: [{ name: "Matosinhos e Leça da Palmeira", adminLevel: 8, default: true }] },
      { name: "Hospital de São João", lat: 41.1829, lon: -8.6014, areas: [{ name: "Paranhos", adminLevel: 8, default: true }] },
    ];
    const { body } = await get(makeApp({ "/motis/geocode": geocode }).app, "/stops?near=Hospital%20Pedro%20Hispnao");
    expect(body.place.name).toBe("Hospital Pedro Hispano");
    // ...and says so: no answer had every word, so the place may be wrong.
    expect(body.place.partialMatch).toBe(true);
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
    expect((await get(app, "/stops/prg:mai:552")).body.stop.id).toBe("prg:mai:552");
    expect((await get(app, "/stops/146334")).body.stop.id).toBe("prg:mai:552");
    const bad = await get(app, `/stops/${encodeURIComponent("Maia (Igreja)")}`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("INVALID_STOP_ID");
  });
});

describe("GET /stops/:stop/departures", () => {
  it("merges live ETAs into the timetable, from now on, incl. trips past midnight", async () => {
    const { body } = await get(makeApp().app, "/stops/prg:mat:229/departures");
    expect(body.after).toBe("2026-12-07T08:00:00+00:00");
    expect(body.realtimeAvailable).toBe(true);
    expect(body.departures.map(brief)).toEqual([
      ["5001", "08:30", "08:33", 3, "2026-12-07"],
      ["5001", "00:10", null, null, "2026-12-07"], // 24:10 on the 7th's service
    ]);
    expect(body.departures[0]).toMatchObject({
      tripId: "[6SZUY][KJTOU]A-U:5001:0:1:0755",
      vehicleId: "[KJTOU]1-205", // qualified from the bare ETA fleet number + the trip's agency
      realtime: true,
      hubStopId: "281263",
      headsign: "Sete Bicas (Metro)",
      lot: "UT1",
    });
    expect(body.unmatchedRealtime.map((u: Json) => u.tripId)).toEqual(["[6SZUY][KJTOU]A-U:9999:0:1:0800"]);
  });

  it("matches an ETA that names another lot's record of the same pole, and reports arrivals separately", async () => {
    const { body } = await get(makeApp().app, "/stops/prg:mai:552/departures");
    expect(body.departures.map(brief)).toEqual([["7001", "08:12", "08:15", 3, "2026-12-07"]]);
    // The departure carries the UT2 record of the pole, not the UT1 one the ETA named.
    expect(body.departures[0]).toMatchObject({ hubStopId: "146334", lot: "UT2" });
    expect(body.arrivalsOnly).toBe(1); // 6012 07:30 ends here at 08:05
    expect(body.unmatchedRealtime).toEqual([]);
  });

  it("uses the holiday service on 8 Dec and keeps the trip from the night before", async () => {
    const { body } = await get(makeApp().app, "/stops/prg:mat:229/departures?date=2026-12-08");
    expect(body.realtimeAvailable).toBe(false);
    expect(body.departures.map(brief)).toEqual([
      ["5001", "00:10", null, null, "2026-12-07"],
      ["5001", "09:35", null, null, "2026-12-08"],
    ]);
  });

  it("filters by line, and says when a line does not call at the stop", async () => {
    const { app } = makeApp();
    const ok = await get(app, "/stops/prg:mai:552/departures?line=7001&after=00:00");
    expect(ok.body.departures.map((d: Json) => d.line)).toEqual(["7001"]);
    const bad = await get(app, "/stops/prg:mai:552/departures?line=5001");
    expect(bad.status).toBe(404);
    expect(bad.body.error.code).toBe("LINE_NOT_AT_STOP");
  });

  it("reports which lots have a timetable, and refuses dates no plan covers", async () => {
    const { app } = makeApp();
    const { body } = await get(app, "/stops/prg:mat:229/departures");
    expect(body.timetable.lots.map((l: Json) => `${l.lot}:${l.planId}`)).toEqual(["UT1:6SZUY", "UT2:FR6KW"]);
    expect(body.timetable.lotsWithoutTimetable).toEqual(["UT3", "UT4", "UT5", "UT6"]);
    const out = await get(app, "/stops/prg:mat:229/departures?date=2027-01-05");
    expect(out.status).toBe(400);
    expect(out.body.error.code).toBe("DATE_OUTSIDE_TIMETABLE");
  });

  it("only takes stop ids", async () => {
    const { status, body } = await get(makeApp().app, "/stops/Cruz%20de%20Pau/departures");
    expect(status).toBe(400);
    expect(body.error.code).toBe("INVALID_STOP_ID");
  });
});

describe("GET /lines", () => {
  it("finds by exact number first, then prefix", async () => {
    const { app } = makeApp();
    const { body } = await get(app, "/lines?query=5001");
    expect(body.lines[0]).toMatchObject({ id: "5001", lot: "UT1", hubLineId: "[KJTOU]5001" });
    const prefix = await get(app, "/lines?query=50");
    expect(prefix.body.lines.every((l: Json) => l.id.startsWith("50"))).toBe(true);
  });

  it("finds by place served", async () => {
    const { body } = await get(makeApp().app, "/lines?query=angeiras");
    expect(body.lines.map((l: Json) => l.id)).toContain("5001");
  });
});

describe("GET /lines/:line", () => {
  it("returns each direction's ordered stops and its service on the date", async () => {
    const { status, body } = await get(makeApp().app, "/lines/5001?date=2026-12-07");
    expect(status).toBe(200);
    const [dir] = body.directions;
    expect(dir).toMatchObject({ patternId: "[KJTOU]rt:5001:0:1", direction: 0, headsign: "Sete Bicas (Metro)", runsOnDate: true, tripsOnDate: 2 });
    expect(dir.stops.map((s: Json) => s.stopId)).toEqual(["prg:mat:839", "prg:mat:200", "prg:mat:229", "prg:mat:857"]);
    expect(dir.stops[2]).toMatchObject({ name: "Cruz De Pau", known: true, distance: 9.1 });
    expect(dir.nextServiceDate).toBe("2026-12-07");
  });

  it("counts the holiday's trips", async () => {
    const { body } = await get(makeApp().app, "/lines/5001?date=2026-12-08");
    expect(body.directions[0]).toMatchObject({ runsOnDate: true, tripsOnDate: 1 });
  });

  it("404s an unknown line and 400s a bad date", async () => {
    const { app } = makeApp();
    expect((await get(app, "/lines/9999")).body.error.code).toBe("LINE_NOT_FOUND");
    expect((await get(app, "/lines/5001?date=2026-02-30")).body.error.code).toBe("INVALID_DATE");
  });
});

describe("GET /lines/:line/schedule", () => {
  it("lists departures from the first stop, or from a given stop", async () => {
    const { app } = makeApp();
    const first = await get(app, "/lines/5001/schedule?date=2026-12-07");
    expect(first.body.directions[0].stop).toEqual({ id: "prg:mat:839", name: "Caçadores" });
    expect(first.body.directions[0].trips.map((t: Json) => [t.time, t.endTime])).toEqual([
      ["07:55", "08:50"],
      ["23:50", "00:30"],
    ]);
    const atStop = await get(app, "/lines/5001/schedule?date=2026-12-07&stop=prg:mat:229");
    expect(atStop.body.directions[0].trips.map((t: Json) => t.time)).toEqual(["08:30", "00:10"]);
  });

  it("filters by direction and leaves out directions that only end at the stop", async () => {
    const { app } = makeApp();
    const both = await get(app, "/lines/6012/schedule?date=2026-12-07");
    expect(both.body.directions.map((d: Json) => d.direction)).toEqual([0, 1]);
    const one = await get(app, "/lines/6012/schedule?date=2026-12-07&direction=1");
    expect(one.body.directions.map((d: Json) => d.headsign)).toEqual(["Areosa (via Maia)"]);
    const atMaia = await get(app, "/lines/6012/schedule?date=2026-12-07&stop=prg:mai:552");
    expect(atMaia.body.directions.map((d: Json) => d.direction)).toEqual([1]);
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
