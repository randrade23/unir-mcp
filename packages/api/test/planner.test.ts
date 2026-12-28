import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { lisbonToEpoch } from "../src/lib/time.js";
import { buildTimetable, type GtfsFiles } from "../src/services/gtfs.js";
import { buildNetworkIndex } from "../src/services/network-index.js";
import { buildRoutingNetwork, type Endpoint, raptor, raptorMany, type RawLeg } from "../src/services/planner.js";
import { detourHub, eta, fixtureHub, NOW, PLAN_FILES, PLANNER_PLANS } from "./helpers.js";
import { AGENCIES, CIDADE_NOVA_TO, LINES, PRAIA_CLARA_FROM, STOPS } from "./network-data.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const T = (id: string) => `[PLANR][OTRE3]${id}`;

async function plan(qs: string, extra: Record<string, unknown> = {}): Promise<{ status: number; body: Json }> {
  const { hub } = fixtureHub({ "/53JAZ/plans": PLANNER_PLANS, "/53JAZ/eta": [], ...extra });
  const res = await createApp({ hub, now: () => NOW }).request(`/plan?${qs}`);
  return { status: res.status, body: await res.json() };
}

/** line@from>to dep-arr, walk legs as ~metres */
const legsOf = (it: Json) =>
  it.legs.map((l: Json) => (l.mode === "bus" ? `${l.line}@${l.from.stopId}>${l.to.stopId} ${l.departureTime}-${l.arrivalTime}` : `walk ${l.distanceM}m`));

describe("GET /plan", () => {
  it("changes buses, including a walk between stops, and keeps the slower direct bus as an option", async () => {
    const { status, body } = await plan("from=prg:mar:10&to=prg:alv:2&after=07:30");
    expect(status).toBe(200);
    expect(body.from).toMatchObject({ type: "stop", stopId: "prg:mar:10", name: "Cruzeiro" });
    expect(body.timetable.lotsWithoutTimetable).toEqual(["UT1", "UT2", "UT4", "UT5", "UT6"]);
    expect(body.itineraries.map((i: Json) => [i.leaveTime, i.arriveTime, i.buses, i.transfers])).toEqual([
      ["07:50", "10:30", 1, 0],
      ["08:00", "09:40", 3, 2],
      // Catches the slow 9104 further on, at Vale da Fonte: leaves later, same arrival.
      ["08:00", "10:30", 2, 1],
      ["08:30", "10:10", 3, 2],
    ]);
    expect(legsOf(body.itineraries[2])).toEqual(["9101@prg:mar:10>prg:mar:20 08:00-08:10", "9104@prg:mar:20>prg:alv:2 08:30-10:30"]);
    expect(legsOf(body.itineraries[1])).toEqual([
      "9101@prg:mar:10>prg:mar:30 08:00-08:40",
      "9102@prg:mar:30>prg:mar:40 08:45-09:00",
      "walk 303m",
      "9103@prg:mar:41>prg:alv:2 09:10-09:40",
    ]);
    const walk = body.itineraries[1].legs[2];
    expect(walk).toMatchObject({ from: { stopId: "prg:mar:40", name: "Cinco Fontes" }, to: { stopId: "prg:mar:41" }, minutes: 5 });
    expect(body.itineraries[1]).toMatchObject({ durationMinutes: 100, walkM: 303 });
    expect(body.itineraries[1].legs[0]).toMatchObject({ tripId: T("W:9101:0800"), lot: "UT3", headsign: "Cruzeiro do Mar", stops: 2, serviceDate: "2026-12-07" });
  });

  it("respects maxTransfers", async () => {
    const { body } = await plan("from=prg:mar:10&to=prg:alv:2&after=07:30&maxTransfers=1");
    expect(body.itineraries.map((i: Json) => [i.leaveTime, i.arriveTime, i.buses])).toEqual([
      ["07:50", "10:30", 1],
      ["08:00", "10:30", 2],
    ]);
    const none = await plan("from=prg:mar:10&to=prg:alv:2&after=07:30&maxTransfers=0");
    expect(none.body.itineraries.map((i: Json) => i.buses)).toEqual([1]);
  });

  it("never makes a change shorter than the minimum change time", async () => {
    // From 08:20 the 08:00 run of 9101 is gone; the 08:30 run reaches Cruzeiro do Mar at 09:10 and can't make the
    // 08:45 9102: it takes the 09:15.
    const { body } = await plan("from=prg:mar:10&to=prg:alv:2&after=08:20");
    expect(legsOf(body.itineraries[0])).toEqual([
      "9101@prg:mar:10>prg:mar:30 08:30-09:10",
      "9102@prg:mar:30>prg:mar:40 09:15-09:30",
      "walk 303m",
      "9103@prg:mar:41>prg:alv:2 09:40-10:10",
    ]);
  });

  it("never waits overnight at a change", async () => {
    const { body } = await plan("from=prg:mar:10&to=prg:alv:1&after=22:00");
    expect(body.itineraries).toEqual([]);
  });

  it("walks from coordinates to the first stop", async () => {
    const { body } = await plan("from=41.5006,-9.5&to=prg:alv:2&date=2026-12-08&after=07:55");
    expect(body.from).toMatchObject({ type: "place", source: "coordinates" });
    const first = body.itineraries[0];
    expect(first.legs[0]).toMatchObject({ mode: "walk", to: { stopId: "prg:mar:10" } });
    expect(first.legs[1]).toMatchObject({ mode: "bus", line: "9101", departureTime: "08:00" });
    expect(first.leaveTime < "08:00").toBe(true);
  });

  it("takes exact stop names as their ids", async () => {
    const byId = await plan("from=prg:mar:10&to=prg:alv:2&after=07:55");
    const index = buildNetworkIndex(AGENCIES, STOPS, LINES);
    const names = ["prg:mar:10", "prg:alv:2"].map((id) => index.stopById.get(id)!.name);
    const byName = await plan(`from=${encodeURIComponent(names[0]!)}&to=${encodeURIComponent(names[1]!.toLowerCase())}&after=07:55`);
    expect(byName.status).toBe(200);
    expect(byName.body.from).toMatchObject({ type: "stop", name: names[0] });
    expect(byName.body.to).toMatchObject({ type: "stop", name: names[1] });
    expect(byName.body.itineraries).toEqual(byId.body.itineraries);
  });

  it("lists the candidates for an ambiguous end, and refuses other text", async () => {
    const ambiguous = await plan("from=Igreja&to=prg:alv:2");
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.error.code).toBe("STOP_AMBIGUOUS");
    expect(ambiguous.body.error.details.candidates.length).toBeGreaterThan(1);
    const unknown = await plan("from=prg:mar:10&to=Largo%20Secreto");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("PLACE_NOT_FOUND");
    expect(JSON.stringify(unknown.body)).not.toContain("Secreto");
  });

  describe("backups", () => {
    it("lists the slower buses that leave before an option, which the best options hide", async () => {
      const { status, body } = await plan("from=prg:mar:10&to=prg:alv:2&date=2026-12-10&after=18:30");
      expect(status).toBe(200);
      expect(body.itineraries.map((i: Json) => [i.leaveTime, i.arriveTime, i.buses])).toEqual([
        ["18:43", "18:50", 1],
        ["19:08", "19:15", 1],
      ]);
      // Boarded at Cruzeiro itself, not by walking to the stop before it to catch the same bus two minutes earlier.
      expect(legsOf(body.itineraries[0])).toEqual(["9201@prg:mar:10>prg:alv:2 18:43-18:50"]);
      // Every bus one could board before the 18:43 that still gets there before waiting for the 19:08 would, each with
      // its best ways on: the 9205 although the 9202 is better, since either may run late. From the 9202, change and
      // arrive earlier, or stay on. Not the 18:31 9203: arriving at 19:30, it is worse than waiting for the 19:08. Nor
      // the 18:43's own bus, caught at Escola Nova or changed onto at Vale da Fonte (18:46 -> 18:50): no backup if
      // that bus runs late; the change to the 9204 is.
      expect(body.backups.map((b: Json) => [b.backupFor, b.leaveTime, b.arriveTime, b.buses, legsOf(b)])).toEqual([
        [0, "18:33", "18:59", 1, ["9205@prg:mar:10>prg:alv:2 18:33-18:59"]],
        [0, "18:35", "18:52", 2, ["9202@prg:mar:10>prg:mar:20 18:35-18:40", "9204@prg:mar:20>prg:alv:2 18:44-18:52"]],
        [0, "18:35", "18:58", 1, ["9202@prg:mar:10>prg:alv:2 18:35-18:58"]],
      ]);
    });

    it("is empty when no option hides an earlier bus", async () => {
      const { body } = await plan("from=prg:mar:10&to=prg:alv:2&after=07:30");
      expect(body.itineraries).toHaveLength(4);
      expect(body.backups).toEqual([]);
    });

  });

  describe("with live times", () => {
    // 9101 08:00 at Cruzeiro (hub 100010), Vale da Fonte (100020) and Cruzeiro do Mar (100030), seq 1-3.
    const late = (times: [number, string, string][]) => ({ "/53JAZ/eta": times.map(([seq, stop, hhmm]) => eta(T("W:9101:0800"), stop, seq, hhmm, "3-100")) });

    it("boards a late bus the timetable says has gone", async () => {
      const etas = late([[1, "100010", "08:05"], [2, "100020", "08:15"], [3, "100030", "08:43"]]);
      const { body } = await plan("from=prg:mar:10&to=prg:alv:2&after=08:03", etas);
      expect(body.realtime).toEqual({ applied: true, liveTrips: 1 });
      const first = body.itineraries[0];
      expect([first.leaveTime, first.arriveTime, first.buses]).toEqual(["08:05", "09:40", 3]);
      expect(first.legs[0]).toMatchObject({
        tripId: T("W:9101:0800"),
        departureTime: "08:00",
        arrivalTime: "08:40",
        realtime: { estimatedDepartureTime: "08:05", departureDelayMinutes: 5, estimatedArrivalTime: "08:43", arrivalDelayMinutes: 3 },
      });
      expect(first.legs[1]).toMatchObject({ tripId: T("W:9102:0845"), realtime: null });
      // By the timetable alone, the first bus is the 08:30.
      const scheduled = await plan("from=prg:mar:10&to=prg:alv:2&after=08:03");
      expect(scheduled.body.realtime).toEqual({ applied: true, liveTrips: 0 });
      expect(scheduled.body.itineraries[0].leaveTime).toBe("08:30");
    });

    it("replaces a change the delay breaks", async () => {
      // 6 min late at Cruzeiro do Mar (08:46): the 08:45 9102 is gone. By the timetable, 08:00 -> 09:40 via that change.
      const etas = late([[1, "100010", "08:00"], [2, "100020", "08:16"], [3, "100030", "08:46"]]);
      const { body } = await plan("from=prg:mar:10&to=prg:alv:2&after=08:00", etas);
      expect(body.itineraries.map((i: Json) => [i.leaveTime, i.arriveTime, i.buses])).toEqual([
        ["08:00", "10:30", 2],
        ["08:30", "10:10", 3],
      ]);
      expect(legsOf(body.itineraries[0])).toEqual(["9101@prg:mar:10>prg:mar:20 08:00-08:10", "9104@prg:mar:20>prg:alv:2 08:30-10:30"]);
      expect(body.itineraries[0].legs[0].realtime).toMatchObject({ estimatedArrivalTime: "08:16", arrivalDelayMinutes: 6 });
      expect(body.itineraries.flatMap((i: Json) => i.legs.map((l: Json) => l.tripId))).not.toContain(T("W:9102:0845"));
    });

    it("never boards a bus at a stop it has passed, and ignores live data for a start in the past", async () => {
      // The 08:00 has an ETA only for Cruzeiro do Mar: it is past Cruzeiro already.
      const etas = late([[3, "100030", "08:41"]]);
      const { body } = await plan("from=prg:mar:10&to=prg:alv:2&after=08:00", etas);
      expect(body.itineraries[0].leaveTime).toBe("08:30");
      const past = await plan("from=prg:mar:10&to=prg:alv:2&after=07:30", etas);
      expect(past.body.realtime).toEqual({ applied: false, liveTrips: 0 });
      expect(past.body.itineraries[1]).toMatchObject({ leaveTime: "08:00", arriveTime: "09:40" });
    });
  });

  it("offers walking when the ends are close, and rejects the same stop twice", async () => {
    const near = await plan("from=prg:mar:40&to=prg:mar:41&after=08:00");
    expect(near.body.itineraries).toHaveLength(1);
    expect(near.body.itineraries[0]).toMatchObject({ buses: 0, walkM: 303, durationMinutes: 5 });
    const same = await plan("from=prg:mar:40&to=PRG:MAR:40");
    expect(same.status).toBe(400);
    expect(same.body.error.code).toBe("SAME_ORIGIN_AND_DESTINATION");
  });

  it("explains an empty answer", async () => {
    const { body } = await plan("from=prg:mar:10&to=prg:alv:2&after=10:00");
    expect(body.itineraries).toEqual([]);
    expect(body.note).toMatch(/No journey/);
  });

  it("is deterministic", async () => {
    const a = await plan("from=prg:mar:10&to=prg:alv:2&after=07:30");
    const b = await plan("from=prg:mar:10&to=prg:alv:2&after=07:30");
    expect(JSON.stringify(a.body)).toBe(JSON.stringify(b.body));
  });
});

describe("GET /plan, a detour because one lot runs no trips", () => {
  // Modelled on a question asked in the school holidays, whose only answer was a long detour, 08:01 -> 09:48. The direct 4011
  // (UT4) is in the data, but its plan removes its only weekday service from 21 to 31 Dec, so UT4 runs no trip at all then,
  // while UT5 switches to its holiday service, which is how the 5046 runs on the 23rd.
  const ask = async (date: string, after: string, edit?: Parameters<typeof detourHub>[0]) => {
    const { hub } = detourHub(edit);
    const res = await createApp({ hub, now: () => NOW }).request(`/plan?from=${PRAIA_CLARA_FROM}&to=${CIDADE_NOVA_TO}&date=${date}&after=${after}`);
    expect(res.status).toBe(200);
    return (await res.json()) as Json;
  };
  const lines = (body: Json) => body.itineraries.map((i: Json) => [i.leaveTime, i.arriveTime, i.legs.filter((l: Json) => l.mode === "bus").map((l: Json) => l.line).join("+")]);

  it("takes the direct 4011 on a school day", async () => {
    const body = await ask("2026-12-18", "07:15");
    expect(lines(body)[0]).toEqual(["07:30", "08:21", "4011"]);
    expect(lines(body).map((x: string[]) => x[2])).not.toContain("5031+5046");
    expect(body.timetable.lotsWithoutService).toEqual([]);
  });

  it("on 23 Dec finds only the detour, and says that UT4 runs no trip that day", async () => {
    const body = await ask("2026-12-23", "08:00");
    expect(lines(body)).toEqual([["08:01", "09:48", "5031+5046"]]);
    expect(legsOf(body.itineraries[0])).toEqual([
      "walk 709m",
      "5031@prg:prc:2>prg:ser:1 08:11-08:47",
      "walk 34m",
      "5046@prg:ser:2>prg:cid:1 09:15-09:44",
      "walk 297m",
    ]);
    expect(body.timetable.lotsWithoutService).toEqual(["UT4"]);
    expect(body.timetable.lots.map((l: Json) => l.lot)).toEqual(["UT4", "UT5"]);
  });

  it("would take the direct 4011 that day if UT4 published its weekday trips", async () => {
    const body = await ask("2026-12-23", "07:15", (files) => {
      files.PLAN4["calendar_dates.txt"] = files.PLAN4["calendar_dates.txt"]!.replace("ut4:WK,20261223,2\n", "");
    });
    expect(lines(body)[0]).toEqual(["07:30", "08:21", "4011"]);
    expect(body.timetable.lotsWithoutService).toEqual([]);
  });
});

async function planMany(qs: string, extra: Record<string, unknown> = {}): Promise<{ status: number; body: Json; calls: string[] }> {
  const { hub, calls } = fixtureHub({ "/53JAZ/plans": PLANNER_PLANS, "/53JAZ/eta": [], ...extra });
  const res = await createApp({ hub, now: () => NOW }).request(`/plan-many?${qs}`);
  return { status: res.status, body: await res.json(), calls };
}

describe("GET /plan-many", () => {
  const DESTS = ["prg:alv:2", "prg:mar:40", "prg:mar:30", "prg:mar:20"];
  const toQs = (ds: string[]) => ds.map((d) => `to=${encodeURIComponent(d)}`).join("&");

  it("answers each destination as plan does for it alone, in input order", async () => {
    const many = await planMany(`from=prg:mar:10&${toQs(DESTS)}&after=07:30&limit=5`);
    expect(many.status).toBe(200);
    expect(many.body).toMatchObject({ provider: "unir", from: { type: "stop", stopId: "prg:mar:10" }, date: "2026-12-07" });
    expect(many.body.results.map((r: Json) => r.to)).toEqual(DESTS);
    for (const [i, d] of DESTS.entries()) {
      const single = await plan(`from=prg:mar:10&to=${d}&after=07:30&limit=5`);
      const r = many.body.results[i];
      expect(r.itineraries.length).toBeGreaterThan(0);
      expect(r.itineraries).toEqual(single.body.itineraries);
      expect(r.destination).toEqual(single.body.to);
      expect(r.error).toBeUndefined();
    }
    expect(many.body.results[0]).not.toHaveProperty("backups");
  });

  it("matches plan on a later day and with maxTransfers, repeated destinations included", async () => {
    const ds = ["prg:alv:2", "prg:alv:2", "prg:mar:40"];
    const many = await planMany(`from=prg:mar:10&${toQs(ds)}&date=2026-12-10&after=18:30&maxTransfers=1&limit=4`);
    for (const [i, d] of ds.entries()) {
      const single = await plan(`from=prg:mar:10&to=${d}&date=2026-12-10&after=18:30&maxTransfers=1&limit=4`);
      expect(many.body.results[i].itineraries).toEqual(single.body.itineraries);
    }
  });

  it("limits itineraries to 3 per destination by default", async () => {
    const { body } = await planMany(`from=prg:mar:10&to=prg:alv:2&after=07:30`);
    expect(body.results[0].itineraries).toHaveLength(3);
    expect(body.assumptions.limit).toBe(3);
  });

  it("reports a destination that fails without failing the others", async () => {
    const { status, body } = await planMany(`from=prg:mar:10&to=prg:alv:2&to=prg:mar:10&to=Nowhere%20Land&to=prg:zzz:999&after=07:30`);
    expect(status).toBe(200);
    expect(body.results.map((r: Json) => [r.to, r.itineraries.length > 0, r.error?.code])).toEqual([
      ["prg:alv:2", true, undefined],
      ["prg:mar:10", false, "SAME_ORIGIN_AND_DESTINATION"],
      ["Nowhere Land", false, "PLACE_NOT_FOUND"],
      ["prg:zzz:999", false, expect.stringMatching(/STOP/)],
    ]);
    expect(body.results[1].destination).toMatchObject({ stopId: "prg:mar:10" });
    expect(body.results[2].destination).toBeUndefined();
  });

  it("explains a destination with no journey", async () => {
    const { body } = await planMany(`from=prg:mar:10&to=prg:alv:2&after=10:00`);
    expect(body.results[0]).toMatchObject({ itineraries: [], note: expect.stringMatching(/No journey/) });
  });

  it("fails as a whole when the origin is wrong, and on 0 or more than 12 destinations", async () => {
    expect((await planMany(`from=prg:zzz:999&to=prg:alv:2`)).status).toBeGreaterThanOrEqual(400);
    expect((await planMany(`from=prg:mar:10`)).status).toBe(400);
    const many = Array.from({ length: 13 }, () => "prg:alv:2");
    const res = await planMany(`from=prg:mar:10&${toQs(many)}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_DESTINATIONS");
    const ok = await planMany(`from=prg:mar:10&${toQs(many.slice(0, 12))}&after=07:30`);
    expect(ok.status).toBe(200);
    expect(ok.body.results).toHaveLength(12);
  });

  it("asks the hub for nothing but its bus data, whatever is typed", async () => {
    const { calls } = await planMany(`from=Cruzeiro&to=prg:alv:2&to=Largo%20Secreto&to=41.5,-9.1001&after=07:55`);
    const busData = ["/53JAZ/agencies", "/53JAZ/network/stops", "/53JAZ/network/lines", "/53JAZ/plans", "/53JAZ/eta"];
    expect(calls.filter((c) => !busData.includes(c))).toEqual([]);
  });
});

describe("raptorMany", () => {
  const index = buildNetworkIndex(AGENCIES, STOPS, LINES);
  const t = buildTimetable([{ ref: { planId: "PLANR", agencyId: "OTRE3", lot: "UT3", activeFrom: 20261201, activeUntil: 20261231 }, files: PLAN_FILES.PLANR as GtfsFiles }]);
  const net = buildRoutingNetwork(t, index, "2026-12-10");
  const ep = (stop: string): Endpoint => new Map([[net.stopIndex.get(stop)!, [0, 0]]]);

  it("returns, per destination, what raptor returns for it alone", () => {
    const origin = ep("prg:mar:10");
    const dests = ["prg:alv:2", "prg:mar:40", "prg:mar:30", "prg:mar:20"].map(ep);
    const t0 = lisbonToEpoch("2026-12-10", "18:30") / 1000;
    const many = raptorMany(net, origin, dests, t0, 3);
    expect(many.map((js) => js.length).some((n) => n > 0)).toBe(true);
    dests.forEach((d, i) => expect(many[i]).toEqual(raptor(net, origin, d, t0, 3)));
  });
});

describe("GET /alerts", () => {
  const day = 86_400_000;
  const alert = (id: string, type: "lines" | "stops" | "agency", refs: [string, string[]][], start: number, end: number | null, agency = "KONE1") => ({
    _id: id,
    agency_id: agency,
    title: `t ${id}`,
    description: "d",
    cause: "CONSTRUCTION",
    effect: "DETOUR",
    active_period_start_date: start,
    active_period_end_date: end,
    info_url: null,
    image_url: null,
    municipality_ids: [],
    coordinates: null,
    reference_type: type,
    references: refs.map(([parent_id, child_ids]) => ({ parent_id, child_ids })),
  });
  const ALERTS = [
    alert("A1", "lines", [["[KONE1]1001", []]], NOW - day, NOW + day),
    alert("A2", "stops", [["100001", ["[2TWO2]2001"]]], NOW + day, null, "2TWO2"),
    alert("A3", "agency", [["2TWO2", []]], NOW - 2 * day, null, "2TWO2"),
    alert("A4", "lines", [["[KONE1]1001", []]], NOW - 3 * day, NOW - day),
    alert("A5", "lines", [["[KONE1]1012", []], ["[KONE1]9999", []]], NOW - day, NOW + day),
  ];
  const alerts = async (qs = "") => {
    const { hub } = fixtureHub({ "/53JAZ/alerts": ALERTS });
    const res = await createApp({ hub, now: () => NOW }).request(`/alerts${qs}`);
    return (await res.json()) as Json;
  };
  const ids = (b: Json) => b.alerts.map((a: Json) => a.id);

  it("maps hub ids to line numbers and poles, drops ended alerts, current first", async () => {
    const body = await alerts();
    expect(ids(body)).toEqual(["A3", "A1", "A5", "A2"]);
    const a2 = body.alerts[3];
    expect(a2).toMatchObject({ lot: "UT2", scope: "stops", activeNow: false, lines: ["2001"], stops: [{ stopId: "prg:alv:1", name: "Alvora (Igreja)", lines: ["2001"] }] });
    expect(body.alerts[2]).toMatchObject({ lines: ["1012"], unresolved: ["[KONE1]9999"] });
  });

  it("filters by line (incl. its lot's agency-wide alerts) and by stop (incl. lines serving it)", async () => {
    expect(ids(await alerts("?line=1001"))).toEqual(["A1"]);
    expect(ids(await alerts("?line=2001"))).toEqual(["A3", "A2"]);
    const byStop = await alerts("?stop=prg:alv:1");
    expect(byStop.stop).toEqual({ stopId: "prg:alv:1", name: "Alvora (Igreja)" });
    expect(ids(byStop)).toEqual(["A3", "A5", "A2"]);
  });
});

describe("raptor", () => {
  const index = buildNetworkIndex(AGENCIES, STOPS, LINES);
  const t = buildTimetable([{ ref: { planId: "PLANR", agencyId: "OTRE3", lot: "UT3", activeFrom: 20261201, activeUntil: 20261231 }, files: PLAN_FILES.PLANR as GtfsFiles }]);
  const net = buildRoutingNetwork(t, index, "2026-12-10");
  const at = (stop: string) => net.stopIndex.get(stop)!;

  it("waits for a bus at the origin rather than walking to its stop before to catch it earlier", () => {
    // From Cruzeiro, or Escola Nova 141 m away (183 m, 153 s on foot), where the 18:43 9201 calls first, at 18:41.
    const origin: Endpoint = new Map([[at("prg:mar:10"), [0, 0]], [at("prg:mar:11"), [153, 183]]]);
    const dest: Endpoint = new Map([[at("prg:alv:2"), [0, 0]]]);
    const t0 = lisbonToEpoch("2026-12-10", "18:36") / 1000;
    const [first] = raptor(net, origin, dest, t0, 1);
    const bus = first!.legs.find((l) => l.kind === "bus") as Extract<RawLeg, { kind: "bus" }>;
    expect(net.routes[bus.route]!.trips[bus.trip]!.trip.id).toBe("[PLANR][OTRE3]B:9201:1843");
    expect(net.stopIds[net.routes[bus.route]!.stops[bus.boardPos]!]).toBe("prg:mar:10");
    expect(first!.legs[0]).toMatchObject({ kind: "access", to: at("prg:mar:10"), walkM: 0 });
  });
});
