/**
 * The text of `near`, `from` or `to`: "lat,lon", a stop id, or a stop's own name (the poles that share it). Nothing
 * else is understood, and nothing here leaves the process: other place names and addresses are the caller's to resolve.
 */
import { conflict, notFound } from "../lib/errors.js";
import { haversineMeters, parseLatLon } from "../lib/geo.js";
import { cmp, cmpLineNumber, normalize } from "../lib/text.js";
import { LEGACY_STOP_RE, type NetworkIndex, resolveStopId, type Stop } from "./network-index.js";

/** Poles of one name this close (chained) are one place: the two sides of a road, the bays of a square. */
const GROUP_M = 250;
/** Most places listed for an ambiguous name: "Igreja" is in dozens. */
export const MAX_CANDIDATES = 20;

export type Resolved = { point: { latitude: number; longitude: number } } | { stops: Stop[] };

/**
 * What a text stands for. Throws STOP_AMBIGUOUS (with the places to choose from) for a name used far apart,
 * STOP_NOT_FOUND for an unknown stop id and PLACE_NOT_FOUND for anything else. No error echoes a name.
 */
export function resolvePlace(text: string, index: NetworkIndex): Resolved {
  const query = text.trim();
  if (LEGACY_STOP_RE.test(query.toLowerCase()) || /^\d+$/.test(query)) return { stops: [resolveStopId(index, query)] };
  const coords = parseLatLon(query);
  if (coords) return { point: { latitude: coords.lat, longitude: coords.lon } };
  const found = placesNamed(query, index.stops);
  if (found.length === 1) return { stops: found[0]! };
  if (found.length > 1) {
    throw conflict("STOP_AMBIGUOUS", 'Stops far apart have this name. Pass the stop id of the one meant (see candidates), or "lat,lon".', {
      candidates: found.slice(0, MAX_CANDIDATES).map((poles) => {
        const [first] = poles as [Stop, ...Stop[]];
        return {
          stopIds: poles.map((s) => s.id),
          name: first.name,
          locality: first.locality,
          parish: first.parish,
          municipality: first.municipality,
          ...middle(poles),
          lines: [...new Set(poles.flatMap((s) => s.lines))].sort(cmpLineNumber),
        };
      }),
      totalCandidates: found.length,
    });
  }
  throw notFound(
    "PLACE_NOT_FOUND",
    'Unknown place. This server accepts an exact stop name, a stop id or "lat,lon", not other place names or addresses. Search stop names with find_stops (query).',
  );
}

/**
 * The places of the stops with exactly this name, ignoring case, accents, punctuation and connecting words: one entry
 * per place, each with its poles in id order. Places are ordered by municipality, then locality.
 */
export function placesNamed(text: string, stops: readonly Stop[]): Stop[][] {
  const q = normalize(text);
  if (!q) return [];
  let places: Stop[][] = [];
  for (const s of stops.filter((x) => normalize(x.name) === q)) {
    const near = places.filter((g) => g.some((o) => haversineMeters(o.latitude, o.longitude, s.latitude, s.longitude) <= GROUP_M));
    places = [...places.filter((g) => !near.includes(g)), [...near.flat(), s]];
  }
  const key = (g: Stop[]) => `${g[0]!.municipality ?? ""}\n${g[0]!.locality ?? ""}\n${g[0]!.id}`;
  return places.map((g) => g.sort((a, b) => cmp(a.id, b.id))).sort((a, b) => cmp(key(a), key(b)));
}

/** The middle of some poles, to six decimals. */
export function middle(poles: readonly Stop[]): { latitude: number; longitude: number } {
  const mean = (v: (s: Stop) => number) => Math.round((poles.reduce((n, s) => n + v(s), 0) / poles.length) * 1e6) / 1e6;
  return { latitude: mean((s) => s.latitude), longitude: mean((s) => s.longitude) };
}
