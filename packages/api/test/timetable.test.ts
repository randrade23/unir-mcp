import { describe, expect, it } from "vitest";
import type { HubEta } from "../src/hub/types.js";
import { buildTimetable, coverage, forEachRow, type GtfsFiles, type PlanRef, serviceCalendar } from "../src/services/gtfs.js";
import { buildEtaSnapshot, etaKey } from "../src/services/realtime.js";
import { fixture, PLAN_FILES } from "./helpers.js";

const ref = (planId: string, agencyId: string, lot: string, from: number, until: number): PlanRef => ({ planId, agencyId, lot, activeFrom: from, activeUntil: until });

describe("serviceCalendar", () => {
  it("expands weekday rules, applies exceptions, and clips to the plan's active range", () => {
    const cal = serviceCalendar(PLAN_FILES["6SZUY"] as GtfsFiles, 20261201, 20261213);
    const weekdays = [...cal.get("A-U")!].sort();
    // Mon 1 Dec .. Sat 13 Dec, without the 8 Dec holiday and weekends.
    expect(weekdays).toEqual([20261201, 20261202, 20261203, 20261204, 20261207, 20261209, 20261210, 20261211]);
    expect([...cal.get("A-S")!].sort()).toEqual([20261205, 20261208, 20261212]);
  });
});

describe("buildTimetable", () => {
  it("qualifies ids like the hub, and keys calls by pole", () => {
    const t = buildTimetable([{ ref: ref("6SZUY", "KJTOU", "UT1", 20261201, 20261231), files: PLAN_FILES["6SZUY"] as GtfsFiles }]);
    const trip = t.trips.get("[6SZUY][KJTOU]A-U:5001:0:1:0755")!;
    expect(trip).toMatchObject({ serviceId: "[6SZUY][KJTOU]A-U", patternId: "[KJTOU]rt:5001:0:1", line: "5001", lot: "UT1" });
    expect(t.callsByStop.get("prg:mat:229")!.map((c) => c.trip.id)).toEqual([
      "[6SZUY][KJTOU]A-U:5001:0:1:0755",
      "[6SZUY][KJTOU]A-S:5001:0:1:0900",
      "[6SZUY][KJTOU]A-U:5001:0:1:2350",
    ]);
    expect(t.warnings).toEqual([]);
  });

  it("drops the dates where two active plans of one lot overlap, instead of choosing one", () => {
    const files = PLAN_FILES["6SZUY"] as GtfsFiles;
    const t = buildTimetable([
      { ref: ref("AAAAA", "KJTOU", "UT1", 20261201, 20261210), files },
      { ref: ref("BBBBB", "KJTOU", "UT1", 20261209, 20261231), files },
    ]);
    expect(t.warnings).toEqual(["UT1: active plans AAAAA and BBBBB overlap 20261209-20261210; those dates are dropped"]);
    expect(t.serviceDates.get("[AAAAA][KJTOU]A-U")!.has(20261209)).toBe(false);
    expect(t.serviceDates.get("[BBBBB][KJTOU]A-U")!.has(20261209)).toBe(false);
    expect(t.serviceDates.get("[AAAAA][KJTOU]A-U")!.has(20261207)).toBe(true);
    expect(t.serviceDates.get("[BBBBB][KJTOU]A-U")!.has(20261211)).toBe(true);
  });

  it("drops a trip id that appears twice", () => {
    const files = { ...(PLAN_FILES["6SZUY"] as GtfsFiles) };
    files["trips.txt"] += "ln:5001:0,A-U,A-U:5001:0:1:0755,Dup,5001,0,rt:5001:0:1,rt:5001:0:1\n";
    const t = buildTimetable([{ ref: ref("6SZUY", "KJTOU", "UT1", 20261201, 20261231), files }]);
    expect(t.trips.has("[6SZUY][KJTOU]A-U:5001:0:1:0755")).toBe(false);
    expect(t.warnings[0]).toMatch(/appears more than once/);
  });
});

describe("forEachRow", () => {
  it("handles quotes, embedded commas and newlines, BOM and CRLF", () => {
    const rows: Record<string, string>[] = [];
    forEachRow('﻿a,b\r\n1,"x, ""y""\nz"\r\n2,plain\r\n', (r) => rows.push(r));
    expect(rows).toEqual([
      { a: "1", b: 'x, "y"\nz' },
      { a: "2", b: "plain" },
    ]);
  });
});

describe("buildEtaSnapshot", () => {
  const e = (trip: string, seq: number, at: number, stop = "1"): HubEta => ({
    trip_id: trip,
    vehicle_id: "v",
    stop_id: stop,
    stop_name: "",
    stop_sequence: seq,
    eta_seconds: 0,
    eta_at: at,
  });

  it("discards runs of 3+ consecutive stops with the very same ETA (the hub's flat prediction)", () => {
    const s = buildEtaSnapshot([e("T", 1, 100), e("T", 2, 200), e("T", 3, 460), e("T", 4, 460), e("T", 5, 460), e("T", 6, 900)]);
    expect([...s.byKey.keys()].sort()).toEqual([etaKey("T", 1), etaKey("T", 2), etaKey("T", 6)]);
    expect([...s.unreliable].sort()).toEqual([etaKey("T", 3), etaKey("T", 4), etaKey("T", 5)]);
  });

  it("keeps two equal neighbours, and drops a duplicated trip+sequence entirely", () => {
    const s = buildEtaSnapshot([e("T", 1, 100), e("T", 2, 100), e("U", 1, 5, "a"), e("U", 1, 7, "b")]);
    expect(s.byKey.has(etaKey("T", 1)) && s.byKey.has(etaKey("T", 2))).toBe(true);
    expect(s.byKey.has(etaKey("U", 1))).toBe(false);
    expect(s.unreliable.has(etaKey("U", 1))).toBe(true);
  });
});

describe("coverage", () => {
  // UT4's plan 9PBPN (recorded 2026-12-22) removes its only weekday service from 21 to 31 Dec; UT5's runs on.
  const rec = fixture<{ planFiles: Record<string, GtfsFiles> }>("espinho-casa-da-musica.json");
  const t = buildTimetable([
    { ref: ref("9PBPN", "VZAS3", "UT4", 20261111, 20261231), files: rec.planFiles["9PBPN"]! },
    { ref: ref("6QSUJ", "8NDX4", "UT5", 20261111, 20261231), files: rec.planFiles["6QSUJ"]! },
  ]);
  const all = ["UT1", "UT2", "UT3", "UT4", "UT5", "UT6"];

  it("lists lots whose timetable covers the date but runs no trip on it", () => {
    expect(coverage(t, 20261223, all)).toMatchObject({ lotsWithoutTimetable: ["UT1", "UT2", "UT3", "UT6"], lotsWithoutService: ["UT4"] });
    expect(coverage(t, 20261218, all).lotsWithoutService).toEqual([]);
    // 25 Dec, a holiday: neither lot runs a trip in the excerpt.
    expect(coverage(t, 20261225, all).lotsWithoutService).toEqual(["UT4", "UT5"]);
  });

  it("does not count a service with dates but no trip", () => {
    // UT4's Saturday service, from its calendar.txt, without any of its trips.
    const files = { ...rec.planFiles["9PBPN"]! };
    files["calendar.txt"] += "ut4:AS,0,0,0,0,0,1,0,20260901,20270915\n";
    const sat = buildTimetable([{ ref: ref("9PBPN", "VZAS3", "UT4", 20261111, 20261231), files }]);
    expect(sat.serviceDates.get("[9PBPN][VZAS3]ut4:AS")!.has(20261219)).toBe(true);
    expect(coverage(sat, 20261219, ["UT4"]).lotsWithoutService).toEqual(["UT4"]);
  });
});
