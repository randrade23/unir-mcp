import { describe, expect, it } from "vitest";
import { compactDepartures, compactStops } from "../src/compact.js";

const stop = {
  id: "prg:mai:552",
  name: "Igreja",
  latitude: 41.2,
  longitude: -8.6,
  locality: null,
  parish: "Maia",
  municipality: "Maia",
  district: "Porto",
  status: "active",
  lines: ["5001"],
  lots: [{ hubStopId: "1", agencyId: "A", lot: "UT1" }],
};
const row = {
  line: "5001",
  lineName: "Maia - Porto",
  color: "#000000",
  headsign: "Porto",
  direction: 0,
  patternId: "p",
  tripId: "t",
  serviceDate: "2026-12-18",
  scheduledTime: "09:00",
  scheduled: "2026-12-18T09:00:00+00:00",
  realtime: false,
  estimatedTime: null,
  estimated: null,
  delayMinutes: null,
  vehicleId: null,
  hubStopId: "1",
  stopSequence: 3,
  uncertain: false,
};

describe("compactDepartures", () => {
  const board = {
    stop,
    date: "2026-12-18",
    timetable: { validFrom: "2026-12-01", matchesLiveService: false, version: "v", publishedAt: "x", lots: [{ planId: "P" }], lotsWithoutTimetable: ["UT6"] },
    realtimeAvailable: false,
    unreliableEtasIgnored: 0,
    arrivalsOnly: 4,
    notSeenOnRoad: 0,
    truncated: false,
    unmatchedRealtime: [],
    departures: [row, { ...row, realtime: true, estimatedTime: "09:02", delayMinutes: 0, uncertain: true }],
  };

  it("keeps what a rider is told and drops internal ids, nulls and false row flags", () => {
    expect(compactDepartures(board)).toEqual({
      stop: {
        id: "prg:mai:552",
        name: "Igreja",
        latitude: 41.2,
        longitude: -8.6,
        parish: "Maia",
        municipality: "Maia",
        lines: ["5001"],
        lots: [{ lot: "UT1" }],
      },
      date: "2026-12-18",
      timetable: { validFrom: "2026-12-01", matchesLiveService: false, lotsWithoutTimetable: ["UT6"] },
      realtimeAvailable: false,
      truncated: false,
      departures: [
        { line: "5001", headsign: "Porto", tripId: "t", serviceDate: "2026-12-18", scheduledTime: "09:00", scheduled: "2026-12-18T09:00:00+00:00" },
        {
          line: "5001",
          headsign: "Porto",
          tripId: "t",
          serviceDate: "2026-12-18",
          scheduledTime: "09:00",
          scheduled: "2026-12-18T09:00:00+00:00",
          realtime: true,
          estimatedTime: "09:02",
          delayMinutes: 0,
          uncertain: true,
        },
      ],
    });
  });
});

describe("compactStops", () => {
  it("drops lots, district, nulls and the active status", () => {
    expect(compactStops({ stops: [stop], truncated: false })).toEqual({
      stops: [{ id: "prg:mai:552", name: "Igreja", latitude: 41.2, longitude: -8.6, parish: "Maia", municipality: "Maia", lines: ["5001"] }],
      truncated: false,
    });
  });
});
