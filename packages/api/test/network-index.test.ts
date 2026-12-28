import { describe, expect, it } from "vitest";
import type { HubLine, HubStop } from "../src/hub/types.js";
import { AppError } from "../src/lib/errors.js";
import { buildNetworkIndex, resolveLineId, resolveStopId, stopForAgencyLegacy } from "../src/services/network-index.js";
import { AGENCIES as agencies, LINES as lines, STOPS as stops } from "./network-data.js";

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
    municipality_name: "Alvora",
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

describe("buildNetworkIndex (a consistent network)", () => {
  const index = buildNetworkIndex(agencies, stops, lines);

  it("groups the per-lot hub stops of one pole under its prg code", () => {
    const s = index.stopById.get("prg:alv:1")!;
    expect(s.name).toBe("Alvora (Igreja)");
    expect(s.lots).toEqual([
      { hubStopId: "100001", agencyId: "KONE1", lot: "UT1" },
      { hubStopId: "200001", agencyId: "2TWO2", lot: "UT2" },
    ]);
    // Lines of both lots, sorted numerically.
    expect(s.lines).toEqual(["1003", "1012", "1020", "1101", "1110", "2001"]);
    expect(index.hubStopToStop.get("100001")).toBe("prg:alv:1");
    expect(index.hubStopToStop.get("200001")).toBe("prg:alv:1");
  });

  it("maps (agency, legacy) exactly, and a legacy id alone not at all", () => {
    expect(index.agencyLegacyToHubStop.get("KONE1|prg:alv:1")).toBe("100001");
    expect(index.agencyLegacyToHubStop.get("2TWO2|prg:alv:1")).toBe("200001");
    expect(stopForAgencyLegacy(index, "2TWO2", "prg:alv:1")?.id).toBe("prg:alv:1");
    expect(stopForAgencyLegacy(index, "OTRE3", "prg:alv:1")).toBeUndefined();
  });

  it("has no warnings", () => {
    expect(index.warnings).toEqual([]);
  });

  it("is independent of input order", () => {
    const reversed = buildNetworkIndex([...agencies].reverse(), [...stops].reverse(), [...lines].reverse());
    expect(JSON.stringify(reversed.stops)).toBe(JSON.stringify(index.stops));
    expect(JSON.stringify(reversed.lines)).toBe(JSON.stringify(index.lines));
  });

  it("resolves stop ids exactly and rejects names", () => {
    expect(resolveStopId(index, "prg:alv:1").id).toBe("prg:alv:1");
    expect(resolveStopId(index, " PRG:ALV:1 ").id).toBe("prg:alv:1");
    expect(resolveStopId(index, "200001").id).toBe("prg:alv:1");
    expect(errCode(() => resolveStopId(index, "Alvora (Igreja)"))).toBe("400 INVALID_STOP_ID");
    expect(errCode(() => resolveStopId(index, "prg:mai:999999"))).toBe("404 STOP_NOT_FOUND");
    expect(errCode(() => resolveStopId(index, "999999999"))).toBe("404 STOP_NOT_FOUND");
  });

  it("resolves lines by number or hub id", () => {
    expect(resolveLineId(index, "1001").hubLineId).toBe("[KONE1]1001");
    expect(resolveLineId(index, "[KONE1]1001").id).toBe("1001");
    expect(resolveLineId(index, "1001").lot).toBe("UT1");
    expect(errCode(() => resolveLineId(index, "9999"))).toBe("404 LINE_NOT_FOUND");
  });
});

describe("buildNetworkIndex (collisions are dropped, never guessed)", () => {
  it("drops an (agency, legacy) pair claimed by two hub stops", () => {
    const idx = buildNetworkIndex(agencies, [hubStop("1", "KONE1", "prg:mai:1"), hubStop("2", "KONE1", "prg:mai:1")], []);
    expect(idx.agencyLegacyToHubStop.has("KONE1|prg:mai:1")).toBe(false);
    expect(idx.warnings.join()).toMatch(/KONE1\|prg:mai:1 maps to hub stops 1, 2/);
    // The pole itself still exists; both hub ids resolve to it.
    expect(idx.hubStopToStop.get("2")).toBe("prg:mai:1");
  });

  it("skips a hub stop whose flags name two poles", () => {
    const bad = hubStop("3", "KONE1", "prg:mai:1", {
      flags: [
        { agency_id: "KONE1", stop_id: "prg:mai:1" },
        { agency_id: "2TWO2", stop_id: "prg:mai:2" },
      ],
    });
    const idx = buildNetworkIndex(agencies, [bad], []);
    expect(idx.stops).toEqual([]);
    expect(idx.warnings[0]).toMatch(/hub stop 3 has 2 legacy ids/);
  });

  it("uses the lowest hub id for display when siblings disagree, and says so", () => {
    const idx = buildNetworkIndex(
      agencies,
      [hubStop("20", "2TWO2", "prg:mai:1", { name: "B" }), hubStop("100", "KONE1", "prg:mai:1", { name: "A" })],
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
    const idx = buildNetworkIndex(agencies, [], [l("[KONE1]1", "KONE1"), l("[2TWO2]1", "2TWO2")]);
    expect(errCode(() => resolveLineId(idx, "1"))).toBe("409 LINE_AMBIGUOUS");
    expect(resolveLineId(idx, "[2TWO2]1").agencyId).toBe("2TWO2");
  });
});
