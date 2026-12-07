import { HubApiError, type HubClient, seg } from "../hub/client.js";
import type { HubPattern, HubPatternTrip } from "../hub/types.js";
import { CachedMap } from "../lib/cache.js";
import { cmp } from "../lib/text.js";

const PATTERN_TTL_MS = 60 * 60 * 1000;

/** "2026-12-07" -> 20261207 */
export function dateToInt(date: string): number {
  return Number(date.replaceAll("-", ""));
}

/** 20261207 -> "2026-12-07" */
export function intToDate(n: number): string {
  const s = String(n);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** Lazily fetches and caches pattern versions by id. */
export class PatternStore {
  private readonly cache: CachedMap<HubPattern[]>;

  constructor(hub: HubClient) {
    this.cache = new CachedMap(async (id) => {
      try {
        return await hub.org<HubPattern[]>(`/network/patterns/${seg(id)}`);
      } catch (err) {
        // A pattern listed on a line but not published (yet) is reported by callers as unavailable.
        if (err instanceof HubApiError && err.httpStatus === 404) return [];
        throw err;
      }
    }, PATTERN_TTL_MS);
  }

  /** All versions of a pattern; [] when the hub does not have it. */
  get(patternId: string): Promise<HubPattern[]> {
    return this.cache.get(patternId);
  }
}

export interface PatternForDate {
  /** The version whose stop path/headsign we show. */
  version: HubPattern;
  /** True when at least one version runs on the date. */
  runsOnDate: boolean;
  /** Trip groups running on the date, across the versions valid that day, de-duplicated. */
  trips: HubPatternTrip[];
}

/**
 * Picks pattern versions for a date (deterministic):
 * - versions whose `valid_on` contains the date; all their trips count (de-duplicated by sorted trip ids);
 *   the version shown is the first of those by version_id.
 * - if none runs that day, the version with the latest service date (ties by version_id) is shown, with no trips.
 */
export function patternForDate(versions: HubPattern[], date: string): PatternForDate | null {
  if (versions.length === 0) return null;
  const day = dateToInt(date);
  const sorted = [...versions].sort((a, b) => cmp(a.version_id, b.version_id));
  const valid = sorted.filter((v) => v.valid_on.includes(day));
  if (valid.length === 0) {
    const latest = [...sorted].sort((a, b) => maxOf(b.valid_on) - maxOf(a.valid_on) || cmp(a.version_id, b.version_id))[0]!;
    return { version: latest, runsOnDate: false, trips: [] };
  }
  const seen = new Set<string>();
  const trips: HubPatternTrip[] = [];
  for (const v of valid) {
    for (const t of v.trips) {
      if (!t.valid_on.includes(day)) continue;
      const key = [...t.trip_ids].sort(cmp).join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      trips.push(t);
    }
  }
  return { version: valid[0]!, runsOnDate: true, trips };
}

/** Service dates of all versions, sorted and de-duplicated. */
export function serviceDates(versions: HubPattern[]): number[] {
  return [...new Set(versions.flatMap((v) => v.valid_on))].sort((a, b) => a - b);
}

function maxOf(xs: number[]): number {
  let m = -Infinity;
  for (const x of xs) if (x > m) m = x;
  return m;
}
