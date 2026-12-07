import type { HubClient } from "../hub/client.js";
import type { HubEta, HubVehiclePosition } from "../hub/types.js";
import { Cached } from "../lib/cache.js";

/** The hub refreshes ETAs about every 3 s; one snapshot of the whole network serves all requests for 10 s. */
const ETA_TTL_MS = 10_000;

/** Runs of at least this many consecutive stops with the very same ETA are a hub artifact (see below). */
export const PLATEAU_MIN_RUN = 3;

/**
 * ETAs are keyed by trip and stop sequence, not by hub stop id: about 10% of the hub's ETAs name another lot's
 * record of the same physical pole (e.g. a UT2 trip's ETA at UT1's hub stop). Callers must check that the ETA's
 * hub stop and the scheduled one belong to the same pole.
 */
export const etaKey = (tripId: string, stopSequence: number) => `${tripId}|${stopSequence}`;

export interface EtaSnapshot {
  /** trip|sequence -> ETA, reliable rows only */
  byKey: Map<string, HubEta>;
  /** Keys whose ETA was discarded as unreliable. */
  unreliable: Set<string>;
  /** All reliable rows of one trip, by stop sequence. */
  byTrip: Map<string, HubEta[]>;
}

/**
 * Validates the hub's ETAs, deterministically:
 * - The hub's prediction sometimes flattens: from some stop on, every later stop gets the identical ETA
 *   (observed on about 2% of trips, e.g. 70 stops all at +460 s). Any run of >= PLATEAU_MIN_RUN consecutive
 *   stops with the same `eta_at` is discarded.
 * - A trip|sequence key that appears twice is discarded (both rows).
 */
export function buildEtaSnapshot(etas: HubEta[]): EtaSnapshot {
  const counts = new Map<string, number>();
  for (const e of etas) {
    const k = etaKey(e.trip_id, e.stop_sequence);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const unreliable = new Set<string>();
  const trips = new Map<string, HubEta[]>();
  for (const e of etas) {
    const k = etaKey(e.trip_id, e.stop_sequence);
    if (counts.get(k)! > 1) {
      unreliable.add(k);
      continue;
    }
    trips.set(e.trip_id, [...(trips.get(e.trip_id) ?? []), e]);
  }
  const byKey = new Map<string, HubEta>();
  const byTrip = new Map<string, HubEta[]>();
  for (const [tripId, rows] of trips) {
    rows.sort((a, b) => a.stop_sequence - b.stop_sequence);
    const bad = new Set<number>();
    let start = 0;
    for (let i = 1; i <= rows.length; i++) {
      if (i < rows.length && rows[i]!.eta_at === rows[start]!.eta_at) continue;
      if (i - start >= PLATEAU_MIN_RUN) for (let j = start; j < i; j++) bad.add(j);
      start = i;
    }
    const kept: HubEta[] = [];
    rows.forEach((e, i) => {
      const k = etaKey(e.trip_id, e.stop_sequence);
      if (bad.has(i)) unreliable.add(k);
      else {
        byKey.set(k, e);
        kept.push(e);
      }
    });
    if (kept.length) byTrip.set(tripId, kept);
  }
  return { byKey, unreliable, byTrip };
}

/** Live ETAs for the whole network. Only trips that already have a vehicle appear. */
export class EtaStore {
  private readonly cache: Cached<EtaSnapshot>;

  constructor(hub: HubClient) {
    this.cache = new Cached(async () => buildEtaSnapshot(await hub.org<HubEta[]>("/eta")), ETA_TTL_MS, Date.now, false);
  }

  snapshot(): Promise<EtaSnapshot> {
    return this.cache.get();
  }
}

/** The hub asks for at least 3 s between position reads; one snapshot serves all requests for 10 s. */
const POSITIONS_TTL_MS = 10_000;

/** Live vehicle positions for the whole network. Never served stale. */
export class VehicleStore {
  private readonly cache: Cached<HubVehiclePosition[]>;

  constructor(hub: HubClient) {
    this.cache = new Cached(() => hub.org<HubVehiclePosition[]>("/vehicles/positions"), POSITIONS_TTL_MS, Date.now, false);
  }

  positions(): Promise<HubVehiclePosition[]> {
    return this.cache.get();
  }
}

/** Qualified trip id: "[plan][agency]localId". */
export const TRIP_ID_RE = /^\[([A-Z0-9]+)\]\[([A-Z0-9]+)\](\S+)$/;

/** The agency of a qualified trip id, or null when it is not one. */
export function agencyOfTripId(tripId: string): string | null {
  return TRIP_ID_RE.exec(tripId)?.[2] ?? null;
}

/**
 * ETAs carry the bare fleet number ("1-205"); positions the agency-prefixed id ("[KJTOU]1-205").
 * The exact join is "[" + agency of the ETA's trip id + "]" + fleet number (verified live: every position's
 * vehicle prefix equals its agency_id, and fleet numbers are unique within an agency).
 */
export function qualifyVehicleId(tripId: string, fleetNumber: string): string | null {
  if (fleetNumber.startsWith("[")) return fleetNumber;
  const agency = agencyOfTripId(tripId);
  return agency ? `[${agency}]${fleetNumber}` : null;
}
