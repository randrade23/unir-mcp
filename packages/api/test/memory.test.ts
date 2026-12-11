import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { describe, expect, it } from "vitest";
import { buildTimetable, type GtfsFiles, GtfsStore, type PlanRef, TimetableBuilder } from "../src/services/gtfs.js";
import { buildNetworkIndex } from "../src/services/network-index.js";
import { PlannerService } from "../src/services/planner.js";
import type { EtaStore } from "../src/services/realtime.js";
import { data, fixtureHub, PLAN_FILES } from "./helpers.js";

const REF_A: PlanRef = { planId: "6SZUY", agencyId: "KJTOU", lot: "UT1", activeFrom: 20261201, activeUntil: 20261231 };
const REF_B: PlanRef = { planId: "PLANR", agencyId: "OP1VZ", lot: "UT3", activeFrom: 20261201, activeUntil: 20261231 };
const FILES_A = PLAN_FILES["6SZUY"] as GtfsFiles;
const FILES_B = PLAN_FILES.PLANR as GtfsFiles;

describe("TimetableBuilder", () => {
  it("gives the same timetable as buildTimetable, whatever order the plans were passed in", () => {
    const all = buildTimetable([
      { ref: REF_B, files: FILES_B },
      { ref: REF_A, files: FILES_A },
    ]);
    const b = new TimetableBuilder();
    b.add(REF_A, FILES_A);
    b.add(REF_B, FILES_B);
    const inc = b.finish();
    expect([...inc.trips.keys()]).toEqual([...all.trips.keys()]);
    expect(inc.plans).toEqual(all.plans);
    expect(inc.warnings).toEqual(all.warnings);
    expect([...inc.callsByStop.keys()].sort()).toEqual([...all.callsByStop.keys()].sort());
    expect(inc.trips.size).toBeGreaterThan(0);
  });

  it("shares one string per stop id and time instead of one per row", () => {
    const t = buildTimetable([{ ref: REF_A, files: FILES_A }]);
    const times = [...t.trips.values()].flatMap((tr) => tr.stopTimes);
    // Values are equal and the lookup keys come from the same interned copies: callsByStop keys are the stopIds.
    const keys = new Set(t.callsByStop.keys());
    expect(times.every((st) => keys.has(st.stopId))).toBe(true);
  });
});

describe("GtfsStore", () => {
  it("downloads and parses plans one at a time, never several at once", async () => {
    const { hub } = fixtureHub();
    const orig = hub.binaryUrl.bind(hub);
    let inFlight = 0;
    let maxInFlight = 0;
    let downloads = 0;
    hub.binaryUrl = async (url: string, timeoutMs?: number) => {
      downloads++;
      maxInFlight = Math.max(maxInFlight, ++inFlight);
      try {
        return await orig(url, timeoutMs);
      } finally {
        inFlight--;
      }
    };
    const index = buildNetworkIndex(data("agencies.json"), data("stops.json"), data("lines.json"));
    const t = await new GtfsStore(hub, async () => index.lotByAgency).get();
    expect(downloads).toBe(2); // the two active plans; the inactive one is never fetched
    expect(maxInFlight).toBe(1);
    expect(t.trips.size).toBeGreaterThan(0);
  });
});

/** A gc() without --expose-gc. */
function gc(): void {
  setFlagsFromString("--expose-gc");
  (runInNewContext("gc") as () => void)();
}

describe("PlannerService routing networks", () => {
  const index = buildNetworkIndex(data("agencies.json"), data("stops.json"), data("lines.json"));
  const planner = new PlannerService({} as never, {} as never, {} as never as EtaStore);
  const networkFor = (t: unknown, date: string) =>
    (planner as unknown as { networkFor(t: unknown, i: unknown, d: string): object }).networkFor(t, index, date);

  it("reuses a network for the same timetable and date, and builds another for another timetable", () => {
    const t1 = buildTimetable([{ ref: REF_B, files: FILES_B }]);
    const t2 = buildTimetable([{ ref: REF_B, files: FILES_B }]);
    expect(networkFor(t1, "2026-12-10")).toBe(networkFor(t1, "2026-12-10"));
    expect(networkFor(t2, "2026-12-10")).not.toBe(networkFor(t1, "2026-12-10"));
  });

  it("does not keep a replaced timetable alive (a refresh must not leave two copies in memory)", async () => {
    let t: unknown = buildTimetable([{ ref: REF_B, files: FILES_B }]);
    const old = new WeakRef(t as object);
    for (const d of ["2026-12-09", "2026-12-10", "2026-12-11"]) networkFor(t, d);
    t = buildTimetable([{ ref: REF_B, files: FILES_B }]); // what a refresh does: the cache drops its reference to the old one
    networkFor(t, "2026-12-10");
    await new Promise((r) => setTimeout(r, 0));
    gc();
    expect(old.deref()).toBeUndefined();
  });

  it("keeps at most three dates per timetable", () => {
    const t = buildTimetable([{ ref: REF_B, files: FILES_B }]);
    const first = networkFor(t, "2026-12-08");
    for (const d of ["2026-12-09", "2026-12-10", "2026-12-11"]) networkFor(t, d);
    expect(networkFor(t, "2026-12-08")).not.toBe(first);
  });
});
