import type { HubAgency, HubLine, HubStop } from "../hub/types.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { cmp, cmpLineNumber } from "../lib/text.js";

/**
 * Pure, deterministic indexes over the hub's static network data.
 *
 * Identity rules (docs/plan.md, "Identity rules"):
 * - A stop is a physical pole, keyed by its legacy "prg:xxx:n" code. The hub keeps one stop record per lot
 *   at a shared pole; those sibling records are grouped under the pole.
 * - (agency_id, legacy id) -> hub stop id is the only legacy mapping. A legacy id alone is not unique.
 * - Lines are keyed by their short name (unique across lots). A collision makes that number ambiguous.
 * - Collisions are dropped and reported, never resolved by input order.
 */

export const LEGACY_STOP_RE = /^prg:[a-z]{3}:\d+$/;
const HUB_STOP_RE = /^\d+$/;
const HUB_LINE_RE = /^\[[A-Z0-9]+\]\S+$/;

export interface StopLot {
  hubStopId: string;
  agencyId: string;
  lot: string | null; // "UT1"
}

export interface Stop {
  /** Physical stop id, e.g. "prg:mai:552". */
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  locality: string | null;
  parish: string | null;
  municipality: string | null;
  district: string | null;
  status: string;
  /** Line numbers serving this pole (all lots), sorted. */
  lines: string[];
  /** One hub stop record per lot at this pole, sorted by lot then id. */
  lots: StopLot[];
}

export interface Line {
  /** Line number, e.g. "5001". */
  id: string;
  hubLineId: string;
  name: string;
  lot: string | null;
  agencyId: string;
  color: string | null;
  textColor: string | null;
  municipalities: string[];
  localities: string[];
  facilities: string[];
  patternIds: string[];
}

export interface NetworkIndex {
  stops: Stop[]; // sorted by id
  lines: Line[]; // sorted by number
  stopById: Map<string, Stop>;
  /** hub stop id -> pole id */
  hubStopToStop: Map<string, string>;
  /** "agencyId|legacyId" -> hub stop id */
  agencyLegacyToHubStop: Map<string, string>;
  lineByNumber: Map<string, Line>;
  lineByHubId: Map<string, Line>;
  /** Line numbers shared by more than one hub line (should be empty). */
  ambiguousLineNumbers: Map<string, string[]>;
  municipalities: string[];
  /** agency id -> lot code ("UT1"), for every agency of the organization. */
  lotByAgency: Map<string, string>;
  /** Data inconsistencies found while indexing. Each one excluded something rather than guessing. */
  warnings: string[];
}

/** Orders hub stop ids numerically ("99" < "100"), falling back to string order. */
function cmpHubId(a: string, b: string): number {
  return a.length - b.length || cmp(a, b);
}

/** The (agency, legacy) pairs of a hub stop, or an error string when they don't name exactly one pole. */
function legacyPairs(s: HubStop): { legacyId: string; pairs: { agencyId: string; legacyId: string }[] } | string {
  let pairs = (s.flags ?? []).map((f) => ({ agencyId: f.agency_id, legacyId: f.stop_id }));
  if (pairs.length === 0 && s.legacy_ids?.length === 1 && s.agency_ids?.length === 1) {
    pairs = [{ agencyId: s.agency_ids[0]!, legacyId: s.legacy_ids[0]! }];
  }
  const legacyIds = [...new Set(pairs.map((p) => p.legacyId))];
  if (legacyIds.length !== 1) return `hub stop ${s._id} has ${legacyIds.length} legacy ids (${legacyIds.join(", ")}); skipped`;
  const legacyId = legacyIds[0]!;
  if (!LEGACY_STOP_RE.test(legacyId)) return `hub stop ${s._id} has malformed legacy id "${legacyId}"; skipped`;
  return { legacyId, pairs };
}

export function buildNetworkIndex(agencies: HubAgency[], hubStops: HubStop[], hubLines: HubLine[]): NetworkIndex {
  const warnings: string[] = [];
  const lotByAgency = new Map(agencies.map((a) => [a._id, a.code]));

  // ---- lines ----
  const lineByHubId = new Map<string, Line>();
  const byNumber = new Map<string, Line[]>();
  for (const l of [...hubLines].sort((a, b) => cmp(a._id, b._id))) {
    if (lineByHubId.has(l._id)) {
      warnings.push(`duplicate hub line ${l._id}; skipped`);
      continue;
    }
    const line: Line = {
      id: l.short_name,
      hubLineId: l._id,
      name: l.long_name,
      lot: lotByAgency.get(l.agency_id) ?? null,
      agencyId: l.agency_id,
      color: l.color ?? null,
      textColor: l.text_color ?? null,
      municipalities: [...new Set(l.municipality_names ?? [])].sort(cmp),
      localities: [...new Set(l.locality_names ?? [])].sort(cmp),
      facilities: [...(l.facilities ?? [])].sort(cmp),
      patternIds: [...new Set(l.pattern_ids ?? [])].sort(cmp),
    };
    lineByHubId.set(l._id, line);
    byNumber.set(line.id, [...(byNumber.get(line.id) ?? []), line]);
  }
  const lineByNumber = new Map<string, Line>();
  const ambiguousLineNumbers = new Map<string, string[]>();
  for (const [num, ls] of byNumber) {
    if (ls.length === 1) lineByNumber.set(num, ls[0]!);
    else {
      ambiguousLineNumbers.set(num, ls.map((l) => l.hubLineId));
      warnings.push(`line number ${num} is used by ${ls.map((l) => l.hubLineId).join(", ")}; use the hub line id`);
    }
  }
  const lines = [...lineByHubId.values()].sort((a, b) => cmpLineNumber(a.id, b.id) || cmp(a.hubLineId, b.hubLineId));

  // ---- stops ----
  const seenHub = new Set<string>();
  const groups = new Map<string, HubStop[]>();
  const pairOwners = new Map<string, string[]>();
  for (const s of [...hubStops].sort((a, b) => cmpHubId(a._id, b._id))) {
    if (seenHub.has(s._id)) {
      warnings.push(`duplicate hub stop ${s._id}; skipped`);
      continue;
    }
    seenHub.add(s._id);
    const lp = legacyPairs(s);
    if (typeof lp === "string") {
      warnings.push(lp);
      continue;
    }
    groups.set(lp.legacyId, [...(groups.get(lp.legacyId) ?? []), s]);
    for (const p of lp.pairs) {
      const key = `${p.agencyId}|${p.legacyId}`;
      pairOwners.set(key, [...(pairOwners.get(key) ?? []), s._id]);
    }
  }

  const agencyLegacyToHubStop = new Map<string, string>();
  for (const [key, owners] of pairOwners) {
    const unique = [...new Set(owners)];
    if (unique.length === 1) agencyLegacyToHubStop.set(key, unique[0]!);
    else warnings.push(`(agency, legacy) ${key} maps to hub stops ${unique.join(", ")}; mapping dropped`);
  }

  const stopById = new Map<string, Stop>();
  const hubStopToStop = new Map<string, string>();
  for (const [legacyId, members] of groups) {
    // members are already in hub-id order; the first one supplies the descriptive fields.
    const head = members[0]!;
    for (const field of ["name", "latitude", "longitude", "municipality_name"] as const) {
      const values = new Set(members.map((m) => m[field]));
      if (values.size > 1) warnings.push(`pole ${legacyId}: hub stops disagree on ${field}; using hub stop ${head._id}`);
    }
    const lineNumbers = new Set<string>();
    for (const m of members) {
      for (const lid of m.line_ids ?? []) {
        const line = lineByHubId.get(lid);
        if (line) lineNumbers.add(line.id);
      }
    }
    const lots: StopLot[] = members
      .map((m) => {
        const agencyId = (m.flags?.[0]?.agency_id ?? m.agency_ids?.[0])!;
        return { hubStopId: m._id, agencyId, lot: lotByAgency.get(agencyId) ?? null };
      })
      .sort((a, b) => cmp(a.lot ?? "~", b.lot ?? "~") || cmpHubId(a.hubStopId, b.hubStopId));
    const stop: Stop = {
      id: legacyId,
      name: head.name,
      latitude: head.latitude,
      longitude: head.longitude,
      locality: head.locality_name || null,
      parish: head.parish_name || null,
      municipality: head.municipality_name || null,
      district: head.district_name || null,
      status: members.some((m) => m.lifecycle_status === "active") ? "active" : head.lifecycle_status,
      lines: [...lineNumbers].sort(cmpLineNumber),
      lots,
    };
    stopById.set(legacyId, stop);
    for (const m of members) hubStopToStop.set(m._id, legacyId);
  }
  const stops = [...stopById.values()].sort((a, b) => cmp(a.id, b.id));
  const municipalities = [...new Set(stops.map((s) => s.municipality).filter((m): m is string => !!m))].sort(cmp);

  return {
    stops,
    lines,
    stopById,
    hubStopToStop,
    agencyLegacyToHubStop,
    lineByNumber,
    lineByHubId,
    ambiguousLineNumbers,
    municipalities,
    lotByAgency,
    warnings,
  };
}

/** Resolves a stop id (exact): "prg:xxx:n" or a hub stop id. Names are rejected: use find_stops. */
export function resolveStopId(index: NetworkIndex, input: string): Stop {
  const raw = input.trim();
  const lower = raw.toLowerCase();
  if (LEGACY_STOP_RE.test(lower)) {
    const s = index.stopById.get(lower);
    if (s) return s;
    throw notFound("STOP_NOT_FOUND", `No UNIR stop with id ${lower}.`);
  }
  if (HUB_STOP_RE.test(raw)) {
    const id = index.hubStopToStop.get(raw);
    const s = id ? index.stopById.get(id) : undefined;
    if (s) return s;
    throw notFound("STOP_NOT_FOUND", `No UNIR stop with hub id ${raw}.`);
  }
  throw badRequest(
    "INVALID_STOP_ID",
    `"${raw}" is not a stop id. Stops are identified by id ("prg:mai:552" or a hub id like "106736"); use find_stops to look one up by name.`,
  );
}

/** Maps a vehicle position's (agency, legacy stop id) to a pole. Undefined when there is no exact mapping. */
export function stopForAgencyLegacy(index: NetworkIndex, agencyId: string, legacyId: string): Stop | undefined {
  const hubId = index.agencyLegacyToHubStop.get(`${agencyId}|${legacyId}`);
  const poleId = hubId ? index.hubStopToStop.get(hubId) : undefined;
  return poleId ? index.stopById.get(poleId) : undefined;
}

/** Resolves a line number ("5001") or hub line id ("[KJTOU]5001"), exactly. */
export function resolveLineId(index: NetworkIndex, input: string): Line {
  const raw = input.trim();
  if (HUB_LINE_RE.test(raw)) {
    const l = index.lineByHubId.get(raw);
    if (l) return l;
    throw notFound("LINE_NOT_FOUND", `No UNIR line with hub id ${raw}.`);
  }
  const amb = index.ambiguousLineNumbers.get(raw);
  if (amb) throw conflict("LINE_AMBIGUOUS", `Line number ${raw} is used by more than one lot; pass the hub line id.`, { candidates: amb });
  const l = index.lineByNumber.get(raw);
  if (l) return l;
  throw notFound("LINE_NOT_FOUND", `No UNIR line ${raw}. Use find_lines to search.`);
}
