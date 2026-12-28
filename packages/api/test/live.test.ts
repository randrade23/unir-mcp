import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { agencyOfTripId, qualifyVehicleId } from "../src/services/realtime.js";
import { fixtureHub, NOW } from "./helpers.js";
import { LINES } from "./network-data.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const app = () => createApp({ hub: fixtureHub().hub, now: () => NOW });
const enc = encodeURIComponent;
async function get(path: string): Promise<{ status: number; body: Json }> {
  const res = await app().request(path);
  return { status: res.status, body: await res.json() };
}
const T0755 = "[PLAN1][KONE1]WK:1001:0:1:0755";
const T2350 = "[PLAN1][KONE1]WK:1001:0:1:2350";
const T2001 = "[PLAN2][2TWO2]4200:2001:0:2:0800";

describe("vehicle id join", () => {
  it("qualifies a bare ETA fleet number with the agency of the trip id", () => {
    expect(agencyOfTripId(T0755)).toBe("KONE1");
    expect(qualifyVehicleId(T0755, "1-205")).toBe("[KONE1]1-205");
    expect(qualifyVehicleId("not-a-trip", "1-205")).toBeNull();
    expect(qualifyVehicleId(T0755, "[KONE1]1-205")).toBe("[KONE1]1-205");
  });
});

describe("GET /trips/:tripId", () => {
  it("lists every stop with schedule, ETA and status from the ETAs", async () => {
    const { status, body } = await get(`/trips/${enc(T0755)}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ line: "1001", lot: "UT1", serviceDate: "2026-12-07", live: true, statusSource: "eta", assignedVehicleId: "[KONE1]1-205", assignedVehicleCurrentTripId: null });
    expect(body.stops.map((s: Json) => [s.sequence, s.stopId, s.scheduledTime, s.estimatedTime, s.delayMinutes, s.status])).toEqual([
      [1, "prg:mar:50", "07:55", null, null, "passed"],
      [2, "prg:mar:20", "07:58", null, null, "passed"],
      [3, "prg:mar:30", "08:30", "08:33", 3, "next"],
      // Its ETA names a hub stop of another pole: not used.
      [4, "prg:mar:40", "08:50", null, null, "upcoming"],
    ]);
    expect(body.vehicles.map((v: Json) => [v.vehicleId, v.reportedStop?.id, v.fixAgeSeconds, v.speedKmh])).toEqual([["[KONE1]1-205", "prg:mar:20", 20, 30]]);
  });

  it("matches the cross-lot ETA and lists both vehicles reporting the trip", async () => {
    const { body } = await get(`/trips/${enc(T2001)}`);
    expect(body.stops.find((s: Json) => s.status === "next")).toMatchObject({ sequence: 2, stopId: "prg:alv:1", estimatedTime: "08:15", delayMinutes: 3 });
    expect(body.vehicles.map((v: Json) => v.vehicleId)).toEqual(["[2TWO2]1-205", "[2TWO2]13613"]);
    expect(body.assignedVehicleId).toBe("[2TWO2]13613");
  });

  it("finds last night's run when the trip does not run on the date but continues past midnight into it", async () => {
    // 8 Dec is a holiday: the weekday 23:50 does not run, but the 7 Dec run reaches 00:30 on the 8th.
    const { body } = await get(`/trips/${enc(T2350)}?date=2026-12-08`);
    expect(body.serviceDate).toBe("2026-12-07");
    expect(body.stops.map((s: Json) => s.scheduled)).toEqual([
      "2026-12-07T23:50:00+00:00",
      "2026-12-07T23:55:00+00:00",
      "2026-12-08T00:10:00+00:00",
      "2026-12-08T00:30:00+00:00",
    ]);
  });

  it("does not invent a run: 404 with the next service date", async () => {
    const { status, body } = await get(`/trips/${enc(T0755)}?date=2026-12-08`);
    expect(status).toBe(404);
    expect(body.error).toMatchObject({ code: "TRIP_NOT_RUNNING", details: { nextServiceDate: "2026-12-09" } });
  });

  it("has no status for a run without live data", async () => {
    const { body } = await get(`/trips/${enc(T0755)}?date=2026-12-09`);
    expect(body).toMatchObject({ live: false, statusSource: "none", vehicles: [] });
    expect(body.stops.every((s: Json) => s.status === null && s.estimated === null)).toBe(true);
  });

  it("validates the id", async () => {
    expect((await get("/trips/1001")).body.error.code).toBe("INVALID_TRIP_ID");
    expect((await get(`/trips/${enc("[PLAN1][KONE1]WK:1:0:1:0000")}`)).body.error.code).toBe("TRIP_NOT_FOUND");
  });
});

describe("GET /vehicles", () => {
  it("requires a filter", async () => {
    const { status, body } = await get("/vehicles");
    expect(status).toBe(400);
    expect(body.error.code).toBe("MISSING_FILTER");
  });

  it("lists a line's buses in a stable order, with next stop and delay, and counts unknown poles", async () => {
    const { body } = await get("/vehicles?line=1001");
    expect(body.unknownStops).toBe(1);
    expect(body.vehicles.map((v: Json) => v.vehicleId)).toEqual(["[KONE1]1-205", "[KONE1]1-999"]);
    const [a, b] = body.vehicles;
    expect(a).toMatchObject({ line: "1001", lot: "UT1", headsign: "Cinco Fontes (Metro)", direction: 0, fixAgeSeconds: 20 });
    expect(a.nextStop).toMatchObject({ sequence: 3, stop: { id: "prg:mar:30", name: "Cruzeiro Do Mar", hubStopId: "100030" }, scheduledTime: "08:30", estimatedTime: "08:33", delayMinutes: 3 });
    expect(b).toMatchObject({ tripId: "[PLAN1][KONE1]WK:9999:0:1:0800", headsign: null, reportedStop: null, nextStop: null });
  });

  it("maps a position's stop to its pole exactly, and gives the lot's hub record only if it exists", async () => {
    const { body } = await get(`/vehicles?vehicleId=${enc("[2TWO2]13613")}`);
    expect(body.vehicles).toHaveLength(1);
    expect(body.vehicles[0].reportedStop).toEqual({ id: "prg:alv:2", name: "Castêlo De Alvora (Metro)", hubStopId: null });
    expect(body.vehicles[0].nextStop).toMatchObject({ stop: { id: "prg:alv:1", hubStopId: "200001" }, estimatedTime: "08:15" });
  });

  it("finds a line the hub's line list misses through the timetable, if exactly one agency runs it", async () => {
    const without2001 = LINES.filter((l) => l.short_name !== "2001");
    const a = createApp({ hub: fixtureHub({ "/53JAZ/network/lines": without2001 }).hub, now: () => NOW });
    expect((await a.request("/lines/2001")).status).toBe(404);
    const body: Json = await (await a.request("/vehicles?line=2001")).json();
    expect(body.vehicles.map((v: Json) => v.vehicleId)).toEqual(["[2TWO2]1-205", "[2TWO2]13613"]);
    expect((await a.request("/vehicles?line=8888")).status).toBe(404);
  });

  it("refuses a fleet number used by two lots, and returns [] for a line with no buses", async () => {
    const amb = await get("/vehicles?vehicleId=1-205");
    expect(amb.status).toBe(409);
    expect(amb.body.error.details.candidates).toEqual(["[2TWO2]1-205", "[KONE1]1-205"]);
    expect((await get("/vehicles?vehicleId=13613")).body.vehicles).toHaveLength(1);
    expect((await get("/vehicles?line=1012")).body.vehicles).toEqual([]);
  });
});
