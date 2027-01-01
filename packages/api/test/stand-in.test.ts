import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { buildTimetable, type GtfsFiles, GtfsStore, plansInUse, runsOn } from "../src/services/gtfs.js";
import { NetworkService } from "../src/services/network.js";
import { standInDay } from "../src/services/stand-in.js";
import { AGENCIES, LINES, STOPS } from "./network-data.js";
import { fixtureHub, PLAN_FILES, PLANS } from "./helpers.js";

vi.mock("../src/services/ended-lines.js", () => ({ hasEnded: (line: string, date: string) => line === "1012" && date > "2026-12-31" }));

/** Monday 4 January 2027, 07:30: no plan covers it. */
const NOW = Date.parse("2027-01-04T07:30:00Z");
const ENDED = PLANS.map((p) => ({ ...p, is_active: false }));
const STOPS_TXT =
  "stop_id,stop_name,stop_lat,stop_lon\n" +
  ["prg:mar:50,Pescadores,41.4935,-9.48", "prg:mar:20,Vale Da Fonte,41.485,-9.49", "prg:mar:30,Cruzeiro Do Mar,41.43,-9.47", "prg:mar:40,Cinco Fontes,41.432,-9.45", "prg:alv:1,Alvora (Igreja),41.47,-9.42", "prg:mai:2,Out Of Use,41.5,-9.4"].join("\n");
for (const id of ["PLAN1", "PLAN2"]) PLAN_FILES[id]!["stops.txt"] = STOPS_TXT;

const EMPTY = { "/53JAZ/plans": ENDED, "/53JAZ/network/stops": [], "/53JAZ/network/lines": [], "/53JAZ/eta": [], "/53JAZ/vehicles/positions": [] };
const get = async (app: ReturnType<typeof createApp>, path: string) => {
  const res = await app.request(path);
  return { status: res.status, body: (await res.json()) as any };
};

describe("standInDay", () => {
  const services = (d: string) => new Set(d >= "2026-12-16" ? ["HOLIDAY"] : ["SCHOOL"]);
  const like = (date: string, from = "2026-12-01") => standInDay(date, from, "2026-12-31", services);
  it("takes the same weekday, outside the school break once it is over", () => {
    expect(like("2027-01-05")).toBe("2026-12-15"); // Tuesdays 22 and 29 are in the break, 1 and 8 are holidays
    expect(like("2027-01-04")).toBe("2026-12-14");
  });
  it("takes a Sunday for a holiday, and a day of the break during it", () => {
    expect(like("2027-01-01")).toBe("2026-12-27");
    expect(like("2027-01-02")).toBe("2026-12-26");
  });
  it("falls back to any like day", () => expect(like("2027-01-05", "2026-12-20")).toBe("2026-12-29"));
});

describe("plansInUse", () => {
  const lots = new Map([["KONE1", "UT1"]]);
  const used = (plans: typeof PLANS, today: number) => plansInUse(plans, lots, today).map((p) => p.ref);
  it("reads the active plan, else the last that ended", () => {
    expect(used(PLANS, 20261207).map((r) => r.planId)).toEqual(["PLAN1"]);
    expect(used(ENDED, 20270101)).toMatchObject([{ planId: "PLAN1", activeUntil: 20261231, standInUntil: 20270131 }]);
  });
  it("gives up 31 days after the end", () => expect(used(ENDED, 20270201)).toEqual([]));
  it("stands in only until the next plan starts, and not beside an active one", () => {
    const next = { ...PLANS[0]!, _id: "NEXT1", active_from: 20270108, active_until: 20270630, is_active: false };
    expect(used([...ENDED, next], 20270104)).toMatchObject([{ planId: "PLAN1", standInUntil: 20270107 }]);
    expect(used([...ENDED, { ...next, is_active: true }], 20270108).map((r) => r.planId)).toEqual(["NEXT1"]);
  });
});

describe("a timetable that ended", () => {
  const ref = { planId: "PLAN1", agencyId: "KONE1", lot: "UT1", activeFrom: 20261201, activeUntil: 20261231, standInUntil: 20270131 };
  const t = buildTimetable([{ ref, files: PLAN_FILES.PLAN1 as GtfsFiles }]);
  const runs = (line: string, day: number) => t.tripsByLine.get(line)!.some((trip) => runsOn(t, trip, day));
  it("gives later dates a like day's trips", () => {
    expect(runs("1001", 20270104)).toBe(true);
    expect(runs("1001", 20270103)).toBe(false); // no Sunday service
    expect(runs("1001", 20270201)).toBe(false);
  });
  it("gives a line that ended none, and keeps its old dates", () => {
    expect(runs("1012", 20261230)).toBe(true);
    expect(runs("1012", 20270104)).toBe(false);
  });
});

describe("the hub with no plan for today and empty lists", () => {
  it("answers from the last plans' files after a restart, unconfirmed", async () => {
    const app = createApp({ hub: fixtureHub(EMPTY).hub, now: () => NOW });
    const board = await get(app, "/stops/prg:mar:30/departures");
    expect(board.status).toBe(200);
    expect(board.body.stop).toMatchObject({ name: "Cruzeiro Do Mar", lines: ["1001"] });
    expect(board.body.timetable.confirmed).toBe(false);
    expect(board.body.departures[0]).toMatchObject({ line: "1001", scheduledTime: "08:30", serviceDate: "2027-01-04" });
    const trip = await get(app, `/trips/${encodeURIComponent(board.body.departures[0].tripId)}`);
    expect(trip.body.timetable).toEqual({ confirmed: false });
    const plan = await get(app, "/plan?from=prg:mar:50&to=prg:mar:40");
    expect(plan.body.timetable.confirmed).toBe(false);
    expect(plan.body.itineraries.length).toBeGreaterThan(0);
    expect((await get(app, "/lines?query=1001")).body.lines[0]).toMatchObject({ id: "1001", name: "Pescadores - Cinco Fontes", lot: "UT1" });
  });

  it("does not offer a line that ended", async () => {
    for (const extra of [EMPTY, { ...EMPTY, "/53JAZ/network/stops": STOPS, "/53JAZ/network/lines": LINES }]) {
      const app = createApp({ hub: fixtureHub(extra).hub, now: () => NOW });
      expect((await get(app, "/lines/1012")).body.error.code).toBe("LINE_NOT_FOUND");
      expect((await get(app, "/stops/prg:alv:1")).body.stop.lines).not.toContain("1012");
    }
  });

  it("says nothing of it for a date a plan covers", async () => {
    const app = createApp({ hub: fixtureHub().hub, now: () => Date.parse("2026-12-07T08:00:00Z") });
    const out = await get(app, "/stops/prg:mar:30/departures");
    expect(out.body.timetable).not.toHaveProperty("confirmed");
  });

  it("keeps the last good network when the lists turn empty", async () => {
    let now = Date.parse("2026-12-31T20:00:00Z");
    const on = (list: unknown[]) => () => (now < NOW ? list : []);
    const { hub } = fixtureHub({ "/53JAZ/network/stops": on(STOPS), "/53JAZ/network/lines": on(LINES) });
    const network = new NetworkService(hub, undefined, () => now);
    const before = await network.get();
    now = NOW;
    const after = await network.get();
    expect(after.stops.length).toBe(before.stops.length);
    expect(after.lineByNumber.has("1012")).toBe(false);
    expect(after.lineByNumber.has("1001")).toBe(true);
  });
});

describe("GtfsStore", () => {
  const lots = async () => new Map(AGENCIES.map((a) => [a._id, a.code]));
  const setup = (plans: () => unknown[]) => {
    let now = NOW;
    const { hub } = fixtureHub({ "/53JAZ/plans": plans });
    const files = vi.spyOn(hub, "binaryUrl");
    return { hub, files, store: new GtfsStore(hub, lots, () => now), later: (min: number) => (now += min * 60_000) };
  };
  it("downloads again only when the plans change, and finds a new one within the hour", async () => {
    let plans: unknown[] = ENDED;
    const s = setup(() => plans);
    const first = await s.store.get();
    s.later(61);
    expect(await s.store.get()).toBe(first);
    expect(s.files).toHaveBeenCalledTimes(2);
    plans = [...ENDED, { ...PLANS[0]!, active_from: 20270101, active_until: 20270630 }];
    s.later(61);
    expect((await s.store.get()).plans.find((p) => p.lot === "UT1")!.activeUntil).toBe(20270630);
  });
  it("keeps the timetable held when the list is empty", async () => {
    let plans: unknown[] = ENDED;
    const s = setup(() => plans);
    const first = await s.store.get();
    plans = [];
    s.later(7 * 60);
    expect(await s.store.get()).toBe(first);
  });
  it("answers without a lot whose ended plan has no file left, and fails when none has", async () => {
    const gone = (id: string) => ({ ...ENDED.find((p) => p._id === id)!, operation_gtfs_normalized_url: "https://storage.test/plans/GONE.zip" });
    const one = setup(() => [gone("PLAN1"), ENDED[1]]);
    expect((await one.store.get()).plans.length).toBeGreaterThan(0);
    const none = setup(() => [gone("PLAN1"), gone("PLAN2")]);
    await expect(none.store.get()).rejects.toThrow("GTFS download failed");
  });
});
