import { describe, expect, it } from "vitest";
import type { HubAgency, HubLine, HubStop } from "../src/hub/types.js";
import { AppError } from "../src/lib/errors.js";
import { buildNetworkIndex, resolveLineId, resolveStopId, stopForAgencyLegacy } from "../src/services/network-index.js";
import { data } from "./helpers.js";

const agencies = data<HubAgency[]>("agencies.json");
const stops = data<HubStop[]>("stops.json");
const lines = data<HubLine[]>("lines.json");

function hubStop(id: string, agency: string, legacy: string, extra: Partial<HubStop> = {}): HubStop {
  return {
    _id: id,
    name: "Test",
    latitude: 41.2,
    longitude: -8.6,
    agency_ids: [agency],
    flags: [{ agency_id: agency, stop_id: legacy }],
    legacy_ids: [legacy],
    line_ids: [],
    route_ids: [],
    pattern_ids: [],
    lifecycle_status: "active",
    municipality_name: "Maia",
    ...extra,
  };
}

const errCode = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof AppError ? `${e.status} ${e.code}` : String(e);
  }
  return "no error";
};

describe("buildNetworkIndex (recorded hub data)", () => {
  const index = buildNetworkIndex(agencies, stops, lines);

  it("groups the per-lot hub stops of one pole under its prg code", () => {
    const s = index.stopById.get("prg:mai:552")!;
    expect(s.name).toBe("Maia (Igreja)");
    expect(s.lots).toEqual([
      { hubStopId: "106736", agencyId: "KJTOU", lot: "UT1" },
      { hubStopId: "146334", agencyId: "1H6XC", lot: "UT2" },
    ]);
    // Lines of both lots, sorted numerically.
    expect(s.lines).toEqual(["6001", "6003", "6012", "6305", "6313", "7001"]);
    expect(index.hubStopToStop.get("106736")).toBe("prg:mai:552");
    expect(index.hubStopToStop.get("146334")).toBe("prg:mai:552");
  });

  it("maps (agency, legacy) exactly, and a legacy id alone not at all", () => {
    expect(index.agencyLegacyToHubStop.get("KJTOU|prg:mai:552")).toBe("106736");
    expect(index.agencyLegacyToHubStop.get("1H6XC|prg:mai:552")).toBe("146334");
    expect(stopForAgencyLegacy(index, "1H6XC", "prg:mai:552")?.id).toBe("prg:mai:552");
    expect(stopForAgencyLegacy(index, "OP1VZ", "prg:mai:552")).toBeUndefined();
  });

  it("has no warnings on real data", () => {
    expect(index.warnings).toEqual([]);
  });

  it("is independent of input order", () => {
    const reversed = buildNetworkIndex([...agencies].reverse(), [...stops].reverse(), [...lines].reverse());
    expect(JSON.stringify(reversed.stops)).toBe(JSON.stringify(index.stops));
    expect(JSON.stringify(reversed.lines)).toBe(JSON.stringify(index.lines));
  });

  it("resolves stop ids exactly and rejects names", () => {
    expect(resolveStopId(index, "prg:mai:552").id).toBe("prg:mai:552");
    expect(resolveStopId(index, " PRG:MAI:552 ").id).toBe("prg:mai:552");
    expect(resolveStopId(index, "146334").id).toBe("prg:mai:552");
    expect(errCode(() => resolveStopId(index, "Maia (Igreja)"))).toBe("400 INVALID_STOP_ID");
    expect(errCode(() => resolveStopId(index, "prg:mai:999999"))).toBe("404 STOP_NOT_FOUND");
    expect(errCode(() => resolveStopId(index, "999999999"))).toBe("404 STOP_NOT_FOUND");
  });

  it("resolves lines by number or hub id", () => {
    expect(resolveLineId(index, "5001").hubLineId).toBe("[KJTOU]5001");
    expect(resolveLineId(index, "[KJTOU]5001").id).toBe("5001");
    expect(resolveLineId(index, "5001").lot).toBe("UT1");
    expect(errCode(() => resolveLineId(index, "9999"))).toBe("404 LINE_NOT_FOUND");
  });
});

describe("buildNetworkIndex (collisions are dropped, never guessed)", () => {
  it("drops an (agency, legacy) pair claimed by two hub stops", () => {
    const idx = buildNetworkIndex(agencies, [hubStop("1", "KJTOU", "prg:mai:1"), hubStop("2", "KJTOU", "prg:mai:1")], []);
    expect(idx.agencyLegacyToHubStop.has("KJTOU|prg:mai:1")).toBe(false);
    expect(idx.warnings.join()).toMatch(/KJTOU\|prg:mai:1 maps to hub stops 1, 2/);
    // The pole itself still exists; both hub ids resolve to it.
    expect(idx.hubStopToStop.get("2")).toBe("prg:mai:1");
  });

  it("skips a hub stop whose flags name two poles", () => {
    const bad = hubStop("3", "KJTOU", "prg:mai:1", {
      flags: [
        { agency_id: "KJTOU", stop_id: "prg:mai:1" },
        { agency_id: "1H6XC", stop_id: "prg:mai:2" },
      ],
    });
    const idx = buildNetworkIndex(agencies, [bad], []);
    expect(idx.stops).toEqual([]);
    expect(idx.warnings[0]).toMatch(/hub stop 3 has 2 legacy ids/);
  });

  it("uses the lowest hub id for display when siblings disagree, and says so", () => {
    const idx = buildNetworkIndex(
      agencies,
      [hubStop("20", "1H6XC", "prg:mai:1", { name: "B" }), hubStop("100", "KJTOU", "prg:mai:1", { name: "A" })],
      [],
    );
    expect(idx.stopById.get("prg:mai:1")!.name).toBe("B"); // "20" < "100" numerically
    expect(idx.warnings.join()).toMatch(/disagree on name; using hub stop 20/);
  });

  it("makes a shared line number ambiguous instead of picking one", () => {
    const l = (id: string, agency: string): HubLine => ({
      _id: id,
      agency_id: agency,
      short_name: "1",
      long_name: id,
      municipality_names: [],
      locality_names: [],
      pattern_ids: [],
      route_ids: [],
    });
    const idx = buildNetworkIndex(agencies, [], [l("[KJTOU]1", "KJTOU"), l("[1H6XC]1", "1H6XC")]);
    expect(errCode(() => resolveLineId(idx, "1"))).toBe("409 LINE_AMBIGUOUS");
    expect(resolveLineId(idx, "[1H6XC]1").agencyId).toBe("1H6XC");
  });
});
